import { createTimeline, cubicBezier, splitText, utils } from 'animejs';

import type {
  AnimationDefinition,
  AnimationManifest,
  AnimationPatch,
} from './manifest';
import { type SiteMotion, expandManifest, stillState } from './patterns';

/** Equals the schema's RUNTIME_VERSION (a test keeps them equal). The schema
 *  module, with Zod, loads only when the editor sends a draft: a visitor's
 *  page plays manifests validated when they were written. */
export const RUNTIME_VERSION = 19;
const loadSchema = () => import('./manifest');

/** A cheap shape check; full validation happened when the file was written. */
function playableManifest(input: unknown): AnimationManifest {
  const manifest = input as Partial<AnimationManifest> | null;
  if (
    !manifest ||
    manifest.version !== 1 ||
    manifest.renderer !== 'animejs-4.5' ||
    typeof manifest.pageId !== 'string' ||
    !Array.isArray(manifest.targets) ||
    !Array.isArray(manifest.animations)
  )
    throw new Error('Unsupported animation manifest');
  return manifest as AnimationManifest;
}

function cubicBezierPoints(ease: string) {
  const match = /^cubic-bezier\(([^)]+)\)$/.exec(ease);
  const points = match?.[1]!.split(',').map(Number);
  return points?.length === 4 && points.every(Number.isFinite)
    ? (points as [number, number, number, number])
    : null;
}

export type MotionDiagnostic = { animationId: string; message: string };
const CSS_EASE = cubicBezier(0.25, 0.1, 0.25, 1);
function easing(ease: AnimationDefinition['tracks'][number]['ease']) {
  if (ease === 'ease') return CSS_EASE;
  const points = cubicBezierPoints(ease);
  return points ? cubicBezier(...points) : ease;
}
type Timeline = ReturnType<typeof createTimeline>;

/** CSS curves for the eases a scroll timeline plays natively; bounce and
 *  elastic have none, so those stay with the player. */
const CSS_EASES: Record<string, string> = {
  linear: 'linear',
  ease: 'ease',
  inSine: 'cubic-bezier(0.12, 0, 0.39, 0)',
  outSine: 'cubic-bezier(0.61, 1, 0.88, 1)',
  inOutSine: 'cubic-bezier(0.37, 0, 0.63, 1)',
  inQuad: 'cubic-bezier(0.11, 0, 0.5, 0)',
  outQuad: 'cubic-bezier(0.5, 1, 0.89, 1)',
  inOutQuad: 'cubic-bezier(0.45, 0, 0.55, 1)',
  inCubic: 'cubic-bezier(0.32, 0, 0.67, 0)',
  outCubic: 'cubic-bezier(0.33, 1, 0.68, 1)',
  inOutCubic: 'cubic-bezier(0.65, 0, 0.35, 1)',
  inQuart: 'cubic-bezier(0.5, 0, 0.75, 0)',
  outQuart: 'cubic-bezier(0.25, 1, 0.5, 1)',
  inOutQuart: 'cubic-bezier(0.76, 0, 0.24, 1)',
  inQuint: 'cubic-bezier(0.64, 0, 0.78, 0)',
  outQuint: 'cubic-bezier(0.22, 1, 0.36, 1)',
  inOutQuint: 'cubic-bezier(0.83, 0, 0.17, 1)',
  inExpo: 'cubic-bezier(0.7, 0, 0.84, 0)',
  outExpo: 'cubic-bezier(0.16, 1, 0.3, 1)',
  inOutExpo: 'cubic-bezier(0.87, 0, 0.13, 1)',
  inCirc: 'cubic-bezier(0.55, 0, 1, 0.45)',
  outCirc: 'cubic-bezier(0, 0.55, 0.45, 1)',
  inOutCirc: 'cubic-bezier(0.85, 0, 0.15, 1)',
  inBack: 'cubic-bezier(0.36, 0, 0.66, -0.56)',
  outBack: 'cubic-bezier(0.34, 1.56, 0.64, 1)',
  inOutBack: 'cubic-bezier(0.68, -0.6, 0.32, 1.6)',
};
const cssEase = (ease: string) =>
  cubicBezierPoints(ease) ? ease : CSS_EASES[ease];
/** The CSS property each natively played track drives. The individual
 *  transform properties compose, so a move and a scale never overwrite
 *  each other. */
const NATIVE_PROPERTY: Record<string, string> = {
  opacity: 'opacity',
  x: 'translate',
  y: 'translate',
  scale: 'scale',
  rotate: 'rotate',
};
function nativeValue(property: string, value: string | number) {
  if (property === 'x' || property === 'y') {
    const length = typeof value === 'number' ? `${value}px` : value;
    return property === 'x' ? `${length} 0px` : `0px ${length}`;
  }
  if (property === 'rotate' && typeof value === 'number') return `${value}deg`;
  return String(value);
}
type NativeStep = {
  element: HTMLElement;
  property: string;
  from: string | number;
  to: string | number;
  at: number;
  durationMs: number;
  ease: string;
};
type ScrollTimelineConstructor = new (options: {
  source: Element;
}) => AnimationTimeline;
type Mounted = {
  definition: AnimationDefinition;
  timeline: Timeline;
  trigger?: HTMLElement;
  start?: number;
  end?: number;
  began: boolean;
  /** Shown at rest or at its end and never driven (out of its viewport
   *  range, motion off, reduced motion). */
  still?: boolean;
  progress?: number;
  sampledAt?: number;
  /** Direction of the last hover/click play, for class changes at the playhead. */
  forward: boolean;
  /** A one-shot entrance's element, marked with its reveal state. */
  reveal?: HTMLElement;
  /** Played by the browser's scroll timeline instead of the scroll handler. */
  native?: boolean;
  /** Its line split is waiting for fonts: it starts once the lines exist. */
  pending?: boolean;
  syncClasses: () => void;
};
type TextSplit = {
  element: HTMLElement;
  unit: 'words' | 'chars' | 'lines';
  clip: boolean;
  splitter: ReturnType<typeof splitText>;
  /** anime.js split its lines again since the last build. */
  resplit?: boolean;
};
/**
 * Stagger steps per element. A grid stagger follows GSAP's grid "auto": the
 * row wraps where the left edge stops increasing and the distance is taken
 * along one axis, so a line of split characters shares its column delays.
 */
function staggerDistances(
  elements: HTMLElement[],
  stagger: AnimationDefinition['tracks'][number]['stagger'],
) {
  const last = elements.length - 1;
  if (!stagger?.grid)
    return elements.map((_, index) =>
      stagger?.from === 'last' ? last - index : index,
    );
  const lefts = elements.map((element) => element.getBoundingClientRect().left);
  let columns = 1;
  while (columns < lefts.length && lefts[columns]! > lefts[columns - 1]!)
    columns++;
  return elements.map((_, index) => {
    const column = index % columns,
      row = Math.floor(index / columns);
    const [position, max] =
      stagger.axis === 'x'
        ? [column, columns - 1]
        : [row, Math.floor(last / columns)];
    return stagger.from === 'last' ? max - position : position;
  });
}
function withinGroup(element: Element, container: Element, selector: string) {
  const item = element.closest(selector);
  return !!item && item !== container && container.contains(item);
}

// Keep the *whole* opening in view while the visitor scrolls through its
// change. The section provides travel and its sole child is the sticky stage.
// Measure against the section, never the moving wordmark or photograph.
function holdHero(
  view: Window,
  target: HTMLElement,
  end: { element: number; viewport: number },
  finalScale?: number | string,
) {
  const section = target.closest('section');
  const stage = section?.firstElementChild as HTMLElement | null;
  if (
    !section ||
    !stage ||
    section.children.length !== 1 ||
    !stage.contains(target) ||
    !stage.matches('div,article,figure') ||
    stage.querySelector('nav,form') ||
    !['static', 'relative'].includes(view.getComputedStyle(stage).position)
  )
    return;
  const height = stage.offsetHeight;
  // An ad can be a little taller than the phone before it contracts.
  // Only count that contraction if the target covers the whole panel.
  const shrink =
    typeof finalScale === 'number' &&
    finalScale > 0 &&
    finalScale < 1 &&
    Math.abs(target.offsetHeight - height) <= 1
      ? height * (1 - finalScale)
      : 0;
  const excess = Math.max(0, height - view.innerHeight);
  const lead = Math.max(0, excess - shrink);
  if (
    !height ||
    lead > shrink ||
    Math.abs(section.offsetHeight - height) > 1 ||
    (stage.scrollHeight > height + 1 &&
      view.getComputedStyle(stage).overflowY === 'visible')
  )
    return;
  const finish = height * end.element - view.innerHeight * end.viewport;
  if (finish <= 0) return;
  for (
    let parent = section.parentElement;
    parent && parent !== view.document.body;
    parent = parent.parentElement
  ) {
    if (!['visible', 'clip'].includes(view.getComputedStyle(parent).overflowY))
      return;
  }
  const outerStyle = section.getAttribute('style');
  const innerStyle = stage.getAttribute('style');
  const restore = () => {
    if (outerStyle === null) section.removeAttribute('style');
    else section.setAttribute('style', outerStyle);
    if (innerStyle === null) stage.removeAttribute('style');
    else stage.setAttribute('style', innerStyle);
  };
  // Follow the saved end point, with a short settled interval before the
  // next section moves in. No wheel or touch interception.
  const travel = Math.round(finish * 1.2);
  const overflow = view.getComputedStyle(section).overflowY;
  Object.assign(section.style, {
    height: height + travel + 'px',
    boxSizing: 'border-box',
    ...(!['visible', 'clip'].includes(overflow) && { overflow: 'clip' }),
  });
  Object.assign(stage.style, {
    position: 'sticky',
    top: 'var(--ps-hero-top, 0px)',
  });
  // An overlay header is already inside the opening's height. Only
  // reserve an inset when the page actually laid out space above the hero.
  const pageTop = Math.max(
    0,
    section.getBoundingClientRect().top + view.scrollY,
  );
  const inset =
    excess > 0
      ? -lead
      : Math.min(pageTop, parseFloat(view.getComputedStyle(stage).top));
  stage.style.top = inset + 'px';
  // If the layout stretches its child or there isn't room below the
  // navigation, keep the natural layout and the normal in-view timing.
  if (
    !Number.isFinite(inset) ||
    (!excess && (inset < 0 || height + inset > view.innerHeight + 1)) ||
    stage.offsetHeight !== height ||
    section.offsetHeight !== height + travel ||
    view.getComputedStyle(stage).position !== 'sticky'
  ) {
    restore();
    return;
  }
  return { section, height, inset, restore };
}

/** A held composition is an ordinary list with JS off. Enhance only a
 * complete, non-interactive sequence that fits this viewport. No reparenting:
 * CMS anchors, the static reading order and each author's content stay intact. */
function prepareComposition(
  view: Window,
  wrapper: HTMLElement,
  { kind, count }: NonNullable<AnimationDefinition['composition']>,
): (() => void) | undefined {
  type Part = HTMLElement | SVGElement;
  const saved = new Map<Part, string | null>();
  const style = (element: Part, values: Partial<CSSStyleDeclaration>) => {
    if (!saved.has(element)) saved.set(element, element.getAttribute('style'));
    Object.assign(element.style, values);
  };
  const restore = () => {
    for (const [element, value] of saved)
      if (value === null) element.removeAttribute('style');
      else element.setAttribute('style', value);
  };
  if (kind === 'shrinkingHero') {
    // Contract towards the centre while the full panel is in view.
    if (
      wrapper.matches('body,main,nav,header') ||
      wrapper.querySelector('nav,form')
    )
      return;
    style(wrapper, {
      transformOrigin:
        wrapper.offsetHeight > view.innerHeight ? '50% 0' : '50% 50%',
      borderRadius: 'var(--ps-round, 0px)',
      overflow: 'clip',
    });
    return restore;
  }
  if (kind === 'slidingWordmark') {
    if (
      wrapper.querySelector('a,button,input,textarea,select,form,nav') ||
      wrapper.matches('a,button,nav,form')
    )
      return;
    style(wrapper, {
      // Settle along the baseline of the original signature.
      transformOrigin: '100% 100%',
      ...(view.getComputedStyle(wrapper).display === 'inline' && {
        display: 'inline-block',
      }),
    });
    // Measure the actual lettering again after fonts load. A single
    // text block can overrun its box even on a page with no horizontal
    // scroll, leaving the last letter clipped until the animation starts.
    const lettering = wrapper.firstElementChild;
    if (
      lettering &&
      wrapper.children.length === 1 &&
      lettering.matches('p,span,h1,h2') &&
      wrapper.clientWidth &&
      wrapper.scrollWidth > wrapper.clientWidth + 1 &&
      view.getComputedStyle(lettering).scale === 'none'
    ) {
      style(lettering as HTMLElement, {
        scale: String(wrapper.clientWidth / wrapper.scrollWidth),
        transformOrigin: 'left center',
      });
    }
    return restore;
  }
  if (
    kind === 'expandingFrame' ||
    kind === 'circleReveal' ||
    kind === 'maskedMedia'
  ) {
    // A malformed hook must never mask the headline, links or controls.
    if (
      wrapper.matches('a,button,nav,form,video[controls]') ||
      wrapper.querySelector(
        'a,button,nav,form,input,textarea,select,iframe,video[controls],[tabindex]',
      ) ||
      (!wrapper.matches('img,svg,video') &&
        !wrapper.querySelector('img,svg,video')) ||
      wrapper.innerText?.trim()
    )
      return;
    if (kind === 'maskedMedia') {
      const side = wrapper.dataset.psMask;
      const direction =
        side === 'right'
          ? 'left'
          : side === 'top'
            ? 'bottom'
            : side === 'bottom'
              ? 'top'
              : 'right';
      style(wrapper, {
        maskImage: `linear-gradient(to ${direction}, transparent 0%, #000 var(--ps-feather, 18%))`,
      });
    } else {
      style(wrapper, {
        clipPath:
          kind === 'circleReveal'
            ? 'circle(var(--ps-radius, 72%) at 50% 50%)'
            : 'inset(var(--ps-inset, 0%))',
      });
    }
    return restore;
  }
  if (kind === 'expand') {
    if (wrapper.querySelectorAll('img').length !== 1) return;
    style(wrapper, { overflow: 'clip' });
    return restore;
  }
  const beats = [...wrapper.querySelectorAll<HTMLElement>('[data-ps-beat]')];
  if (
    beats.length !== count ||
    beats.some((el, i) => el.dataset.psBeat !== String(i + 1))
  )
    return;
  if (kind === 'spotlight') return restore;
  const stage = wrapper.firstElementChild as HTMLElement | null;
  const stack = beats[0]?.parentElement;
  if (
    !stage ||
    !stack ||
    wrapper.children.length !== 1 ||
    !stage.contains(stack) ||
    stack.children.length !== count ||
    beats.some((el) => el.parentElement !== stack) ||
    stack.querySelector(
      'a,button,input,textarea,select,iframe,video,[tabindex],[contenteditable]',
    )
  )
    return;

  // Generated sections often hide decorative overflow. Preserve the crop
  // with clip, which doesn't capture sticky positioning. Leave scrolling
  // panels and ancestors outside the section alone.
  const section = wrapper.closest('section');
  for (
    let parent: HTMLElement | null = wrapper;
    parent && parent !== wrapper.ownerDocument.body;
    parent = parent.parentElement
  ) {
    const { overflowX, overflowY } = view.getComputedStyle(parent);
    if (overflowY === 'visible' || overflowY === 'clip') continue;
    if (
      (section?.contains(parent) || parent === wrapper) &&
      (overflowY === 'hidden' ||
        (overflowY === 'auto' &&
          overflowX === 'hidden' &&
          parent.scrollHeight <= parent.clientHeight + 1))
    ) {
      style(parent, {
        overflowX: 'clip',
        overflowY: overflowY === 'hidden' ? 'clip' : 'visible',
      });
    } else {
      restore();
      return;
    }
  }
  style(stack, {
    display: 'grid',
    gridTemplateColumns: 'minmax(0, 1fr)',
    gridTemplateRows: 'auto',
    overflow: 'clip',
    gap: '0',
  });
  for (const beat of beats)
    style(beat, {
      gridArea: '1 / 1',
      alignSelf: 'stretch',
      width: '100%',
      minWidth: '0',
      maxWidth: 'none',
      boxSizing: 'border-box',
      margin: '0',
      ...(kind === 'chapters' && {
        clipPath: 'inset(0 var(--ps-right, 0%) 0 var(--ps-left, 0%))',
      }),
    });
  if (kind === 'wordSwap') {
    // Roll the noun and artwork through their own windows. A tall picture
    // must not sweep across the stationary beginning of the headline.
    const paired = beats.every(
      (beat) =>
        beat.children.length >= 2 &&
        beat.children.length === beats[0]!.children.length &&
        ![...beat.childNodes].some(
          (n) => n.nodeType === 3 && n.textContent?.trim(),
        ) &&
        view.getComputedStyle(beat).backgroundColor === 'rgba(0, 0, 0, 0)' &&
        view.getComputedStyle(beat).backgroundImage === 'none',
    );
    for (const beat of beats) {
      if (paired) style(beat, { pointerEvents: 'none' });
      const parts = paired ? ([...beat.children] as Part[]) : [beat];
      for (const el of parts) {
        // Give the word's ascenders and descenders a little room outside
        // tight display type. Move that extra space out of view too.
        const word = paired && el === beat.firstElementChild;
        const edge = word ? '-10%' : '0%';
        const shift = word
          ? 'calc(1.2 * var(--ps-shift, 0%))'
          : 'var(--ps-shift, 0%)';
        style(el, {
          ...(paired && { pointerEvents: 'auto' }),
          translate: '0 ' + shift,
          // A negative inset would expose the previous word's descenders
          // past the edge of its own line after the transition has ended.
          clipPath: `inset(max(${edge}, calc(${edge} - ${shift})) -5% max(${edge}, calc(${edge} + ${shift})) -5%)`,
        });
      }
    }
  }
  const height = stage.offsetHeight;
  const inset = Math.floor((view.innerHeight - height) / 2);
  if (
    !height ||
    inset < 16 ||
    beats.some(
      (el) =>
        !el.offsetHeight ||
        el.scrollWidth > el.clientWidth + 1 ||
        el.scrollHeight > el.clientHeight + 1,
    )
  ) {
    restore();
    return;
  }
  // Centre the stage at both boundaries. Only the space between the
  // boundaries drives the playhead. Releasing it never needs a scroll snap.
  const travel = Math.round(view.innerHeight * (count - 0.5));
  style(wrapper, {
    display: 'block',
    height: view.innerHeight + travel + 'px',
    paddingBlock: inset + 'px',
    boxSizing: 'border-box',
  });
  style(stage, { position: 'sticky', top: inset + 'px', marginBlock: '0' });
  return restore;
}

/** One mounted manifest per root and page: a page's own manifest and the
 *  shared layout manifest play side by side. */
const activeRoots = new WeakMap<
  Document | HTMLElement,
  Map<string, { destroy(): void }>
>();

/** Shared by generated Astro pages and the future editor. No app/server imports. */
export function mountAnimations(
  input: unknown,
  options: {
    root?: Document | HTMLElement;
    manual?: boolean;
    onDiagnostic?: (diagnostic: MotionDiagnostic) => void;
    /** The site's motion style and patterns (`site.json`). */
    site?: SiteMotion | null;
  } = {},
) {
  let manifest = playableManifest(input);
  let site = options.site ?? null;
  const root = options.root ?? document;
  const scope = manifest.pageId;
  activeRoots.get(root)?.get(scope)?.destroy();
  const view =
    root instanceof Document
      ? root.defaultView!
      : root.ownerDocument.defaultView!;
  const reduced = view.matchMedia('(prefers-reduced-motion: reduce)');
  // Preview screenshots ask for the page at rest, as reduced motion shows it.
  const staticView = /(?:^|[?&])__ps_static=1(?:&|$)/.test(
    view.location.search,
  );
  const isReduced = () => staticView || reduced.matches;
  // Motion off (site or page) never moves anything; what each animation
  // shows instead follows its purpose (`stillState`).
  const motionOff = () => !!(site?.motionOff || manifest.motionOff);
  const still = () => motionOff() || isReduced();
  const diagnostics: MotionDiagnostic[] = [];
  let mounted: Mounted[] = [],
    cleanup: Array<() => void> = [],
    destroyed = false,
    frame = 0,
    lastScrollY = view.scrollY;
  // Content a visitor has already seen never disappears. When the player
  // starts after the browser painted the page (a slow connection, a late
  // script), an entrance whose element is on screen and visible keeps its
  // opacity and only moves: hiding it now would flash it out and in. Before
  // the first paint nothing has been seen, so the entrance plays in full.
  // Replay and editor previews always play in full.
  let keepVisible: WeakSet<Element> | null = null;
  let firstMount = true;
  const report = (animationId: string, message: string) => {
    const diagnostic = { animationId, message };
    diagnostics.push(diagnostic);
    options.onDiagnostic?.(diagnostic);
  };
  function resolve(id: string): HTMLElement[] {
    const target = manifest.targets.find((t) => t.id === id);
    if (!target) throw new Error(`Unknown target ${id}`);
    return target.elementIds.flatMap((elementId) => {
      const nodes = root.querySelectorAll<HTMLElement>(
        `[data-ps-animation-id="${elementId}"]`,
      );
      if (nodes.length !== 1)
        throw new Error(`Target ${elementId} matched ${nodes.length} elements`);
      if (!target.selector) return [nodes[0]!];
      const items = [
        ...nodes[0]!.querySelectorAll<HTMLElement>(target.selector),
      ];
      if (!items.length)
        throw new Error(`Group ${elementId} has no ${target.selector}`);
      return items;
    });
  }
  const resolveValue = (
    element: HTMLElement,
    value: string | number | undefined,
  ) => {
    if (typeof value !== 'string' || !value.startsWith('var(')) return value;
    const resolved = view
      .getComputedStyle(element)
      .getPropertyValue(value.slice(4, -1))
      .trim();
    if (!resolved) throw new Error(`Unresolved colour ${value}`);
    return resolved;
  };
  // CSS takes a translate percentage of the element's own box. anime.js
  // converts it against the parent's width instead, and caches that number
  // for every element, so a fade-in-up from 100% travelled the column's width.
  const ownBoxPercent = (
    element: HTMLElement,
    property: string,
    value: string | number | undefined,
  ) => {
    if (typeof value !== 'string' || !/^-?[\d.]+%$/.test(value.trim()))
      return value;
    const size =
      property === 'y' || property === 'translateY'
        ? element.offsetHeight
        : property === 'x' || property === 'translateX'
          ? element.offsetWidth
          : undefined;
    return size === undefined ? value : `${(parseFloat(value) / 100) * size}px`;
  };
  // A native timeline follows scroll position exactly. Time-based smoothing
  // needs the player, both here and in the editor's iframe.
  const NativeScrollTimeline = (
    view as unknown as { ScrollTimeline?: ScrollTimelineConstructor }
  ).ScrollTimeline;
  const nativeScroll =
    !!NativeScrollTimeline && !options.manual && view.top === view;
  const boundary = (
    element: HTMLElement,
    point: { element: number; viewport: number },
    hero?: ReturnType<typeof holdHero>,
  ) => {
    const rect = (hero?.section ?? element).getBoundingClientRect();
    return (
      view.scrollY +
      rect.top -
      (hero?.inset ?? 0) +
      (hero?.height ?? rect.height) * point.element -
      view.innerHeight * point.viewport
    );
  };
  const maxScroll = () =>
    Math.max(
      0,
      (root.ownerDocument ?? view.document).documentElement.scrollHeight -
        view.innerHeight,
    );
  function scroll(continuing?: ReadonlyMap<string, Mounted>) {
    frame = 0;
    if (destroyed || still() || options.manual) return;
    const scrolledDown = view.scrollY > lastScrollY;
    const scrolled = view.scrollY !== lastScrollY;
    lastScrollY = view.scrollY;
    for (const item of mounted) {
      if (item.pending) continue;
      const trigger = item.definition.trigger;
      if (trigger.kind === 'scrollDirection') {
        if (scrolled && !item.still && scrolledDown !== item.forward) {
          item.forward = scrolledDown;
          if (scrolledDown) item.timeline.play();
          else item.timeline.reverse();
        }
        continue;
      }
      if (trigger.kind === 'page') {
        if (item.still) continue;
        const { documentElement } = view.document;
        const max = documentElement.scrollHeight - documentElement.clientHeight;
        const progress =
          max > 0 ? Math.max(0, Math.min(1, view.scrollY / max)) : 0;
        if (progress !== item.progress) {
          item.progress = progress;
          item.timeline.seek(item.timeline.duration * progress, true);
          item.syncClasses();
        }
        continue;
      }
      if (
        trigger.kind === 'load' ||
        trigger.kind === 'hover' ||
        trigger.kind === 'click' ||
        trigger.kind === 'open' ||
        item.still ||
        !item.trigger
      )
        continue;
      if (item.native) continue;
      let start = item.start!;
      if (trigger.kind === 'scroll') {
        let end = item.end!;
        if (trigger.clamp) [start, end] = clampRange(start, end);
        const target =
          end <= start
            ? view.scrollY >= start
              ? 1
              : 0
            : Math.max(0, Math.min(1, (view.scrollY - start) / (end - start)));
        let progress = target;
        const previous = continuing?.get(item.definition.id) ?? item;
        if (trigger.smoothingMs && previous.progress !== undefined) {
          // Ease toward the scroll position like GSAP's numeric scrub. The
          // clock restarts after settling so idle time is never a step.
          const now = view.performance.now();
          const elapsed = now - (previous.sampledAt ?? now);
          item.sampledAt = now;
          progress =
            previous.progress +
            (target - previous.progress) *
              (1 - Math.exp((-4 * elapsed) / trigger.smoothingMs));
          if (Math.abs(target - progress) < 0.001) {
            progress = target;
            item.sampledAt = undefined;
          } else scheduleScroll();
        }
        if (progress !== item.progress) {
          item.progress = progress;
          item.timeline.seek(item.timeline.duration * progress, true);
          item.syncClasses();
        }
      } else if (view.scrollY >= start) {
        if (!item.began) {
          item.began = true;
          item.forward = true;
          item.reveal?.setAttribute('data-ps-reveal', 'playing');
          item.timeline.play();
        }
      } else if (trigger.reverse && item.began) {
        item.began = false;
        item.forward = false;
        item.timeline.reverse();
      } else if (trigger.repeat && item.began) {
        item.began = false;
        item.timeline.pause().seek(0, true);
        item.syncClasses();
      }
    }
  }
  /** A scroll range moved inside what the page can scroll. */
  const clampRange = (start: number, end: number) => {
    const max = maxScroll();
    return [start, end].map((point) => Math.max(0, Math.min(max, point))) as [
      number,
      number,
    ];
  };
  const scheduleScroll = () => {
    if (!frame) frame = view.requestAnimationFrame(() => scroll());
  };
  /** Plays a scroll animation's steps on the page's scroll timeline over
   *  [start, end] (scroll positions). Each step keeps its place in the
   *  animation as keyframe offsets. False, with nothing left running, when
   *  the browser refuses it or two steps drive one property of an element:
   *  the player plays it then. */
  function playNatively(
    steps: NativeStep[],
    duration: number,
    [start, end]: [number, number],
    localCleanup: Array<() => void>,
  ) {
    if (!steps.length || end <= start || !NativeScrollTimeline) return false;
    const animations: Animation[] = [];
    try {
      const scrollTimeline = new NativeScrollTimeline({
        source: view.document.scrollingElement ?? view.document.documentElement,
      });
      const driven = new Map<HTMLElement, Set<string>>();
      for (const step of steps) {
        const property = NATIVE_PROPERTY[step.property]!;
        const properties = driven.get(step.element) ?? new Set();
        if (properties.has(property))
          throw new Error(`Two steps drive ${property}`);
        driven.set(step.element, properties.add(property));
        const total = duration || 1;
        const begin = Math.min(1, step.at / total);
        const finish = Math.min(1, (step.at + step.durationMs) / total);
        const from = nativeValue(step.property, step.from);
        const to = nativeValue(step.property, step.to);
        const keyframes: Keyframe[] = [
          ...(begin > 0 ? [{ offset: 0, [property]: from }] : []),
          { offset: begin, [property]: from, easing: step.ease },
          { offset: Math.max(begin, finish), [property]: to },
          ...(finish < 1 ? [{ offset: 1, [property]: to }] : []),
        ];
        animations.push(
          step.element.animate(keyframes, {
            timeline: scrollTimeline,
            rangeStart: `${start}px`,
            rangeEnd: `${end}px`,
            fill: 'both',
          } as KeyframeAnimationOptions),
        );
      }
    } catch {
      for (const animation of animations) animation.cancel();
      return false;
    }
    localCleanup.push(() => {
      for (const animation of animations) animation.cancel();
    });
    return true;
  }
  function teardown() {
    for (const item of mounted) item.timeline.revert();
    mounted = [];
    for (const fn of cleanup.reverse()) fn();
    cleanup = [];
  }
  // Text splits outlive rebuilds. anime.js splits lines only once fonts are
  // ready, and again when a font loads or the element's width changes,
  // replacing the line elements: each time the player rebuilds with the
  // lines on the page.
  let textSplits: TextSplit[] = [];
  /** The player is splitting: the line split's effect must not rebuild. */
  let quiet = false;
  /** A build reuses an element's splits in the order it made them. A changed
   *  one first reverts the splits the build has not claimed, newest first:
   *  reverting rewrites the element's markup, detaching any newer split. */
  function textSplit(
    element: HTMLElement,
    unit: TextSplit['unit'],
    clip: boolean,
    claimed: Set<TextSplit>,
  ) {
    // A line split that anime.js split again replaced the element's markup
    // and the parts of the splits made on top of it: those are dropped and
    // made again on lines split anew from the original markup.
    const [first, ...later] = textSplits.filter(
      (split) => split.element === element,
    );
    if (first?.resplit && !claimed.has(first)) {
      first.resplit = false;
      if (later.length) {
        for (const { splitter } of later) {
          clearTimeout(splitter.resizeTimeout);
          splitter.resizeObserver.disconnect();
          splitter.html = '';
        }
        textSplits = textSplits.filter((split) => !later.includes(split));
        quiet = true;
        first.splitter.split(true);
        quiet = false;
      }
    }
    const unclaimed = textSplits.filter(
      (split) => split.element === element && !claimed.has(split),
    );
    const next = unclaimed[0];
    if (next && next.unit === unit && next.clip === clip) {
      claimed.add(next);
      return next;
    }
    for (const split of unclaimed.reverse()) revertSplit(split);
    textSplits = textSplits.filter(
      (split) => split.element !== element || claimed.has(split),
    );
    const splitter = splitText(element, {
      [unit]: clip ? { wrap: 'clip' } : true,
    });
    const split: TextSplit = { element, unit, clip, splitter };
    textSplits.push(split);
    claimed.add(split);
    if (unit === 'lines') {
      splitter.addEffect(() => {
        if (quiet) return;
        split.resplit = true;
        rebuild();
      });
      // Split now where fonts allow, so the first mount has its lines.
      quiet = true;
      if (view.document.fonts?.status !== 'loading') splitter.split();
      quiet = false;
    }
    return split;
  }
  function revertSplit({ splitter }: TextSplit) {
    splitter.revert();
    // A line split still waiting for fonts.ready finds no markup to split.
    splitter.html = '';
  }
  const fontsLoaded = () => {
    if (view.document.fonts.status !== 'loading')
      for (const { unit, splitter } of textSplits)
        if (unit === 'lines') splitter.refresh();
    rebuild();
  };
  function initialize(resplitting = false) {
    // Rebuilds follow resizes and late image/font loads; an open menu or a
    // hovered card must stay in its played state across them.
    const playedIds = new Set(
      mounted.filter((item) => item.forward).map((item) => item.definition.id),
    );
    // Carry only in-flight smoothing across late layout changes. A new
    // timeline still needs its first seek, even if no time elapsed.
    const continuing = new Map(
      mounted
        .filter((item) => item.sampledAt !== undefined)
        .map((item) => [item.definition.id, item]),
    );
    // A reveal that already played stays revealed: images loading further
    // down the page rebuild everything, and replaying would flash it hidden.
    // Where each entrance (scroll into view, page load) that has started
    // is: a finished one stays finished, one still playing continues from
    // there. Without this a rebuild during an entrance's delay, which
    // late fonts and images cause, jumped it to its end or restarted it.
    const revealed = new Map(
      mounted
        .filter(
          (item) =>
            (item.definition.trigger.kind === 'enter' ||
              item.definition.trigger.kind === 'load') &&
            item.began,
        )
        .map((item) => [
          item.definition.id,
          {
            time: item.timeline.currentTime,
            done: item.timeline.currentTime >= item.timeline.duration,
          },
        ]),
    );
    teardown();
    diagnostics.length = 0;
    const usedSplits = new Set<TextSplit>();
    const claimedSplits = new Set<TextSplit>();
    const choosing = firstMount;
    const judged = new WeakSet<Element>();
    // Written once every split of this build exists: a split made on top of
    // another keeps the markup it was made from, inline styles included, and
    // puts it back when it is reverted or split again.
    const startValues: Array<{
      element: HTMLElement;
      property: string;
      value: string | number;
    }> = [];
    if (firstMount) {
      firstMount = false;
      if (!options.manual && view.performance.getEntriesByType('paint').length)
        keepVisible = new WeakSet();
    }
    const expanded = expandManifest(manifest, site);
    // Establish all sticky geometry before measuring any other trigger,
    // including ones earlier in the manifest but further down the page.
    const inactive = new Set<string>();
    const prepared = new Map<
      string,
      {
        restore: () => void;
        hero?: ReturnType<typeof holdHero>;
      }
    >();
    for (const definition of expanded.animations) {
      if (
        !definition.composition ||
        !definition.enabled ||
        definition.conversion !== 'converted' ||
        (definition.trigger.kind !== 'scroll' &&
          definition.trigger.kind !== 'enter') ||
        still() ||
        (definition.viewport &&
          (view.innerWidth < definition.viewport.min ||
            view.innerWidth > definition.viewport.max))
      )
        continue;
      try {
        const wrappers = resolve(definition.trigger.targetId);
        const restore =
          wrappers.length === 1 &&
          prepareComposition(view, wrappers[0]!, definition.composition);
        if (!restore) {
          inactive.add(definition.id);
          continue;
        }
        const { kind } = definition.composition;
        const hero =
          definition.trigger.kind === 'scroll' &&
          (kind === 'shrinkingHero' ||
            kind === 'slidingWordmark' ||
            kind === 'maskedMedia')
            ? holdHero(
                view,
                wrappers[0]!,
                definition.trigger.end,
                kind === 'shrinkingHero'
                  ? definition.tracks.find(
                      (track) => track.property === 'scale',
                    )?.to
                  : undefined,
              )
            : undefined;
        prepared.set(definition.id, { restore, hero });
      } catch (error) {
        inactive.add(definition.id);
        report(definition.id, String(error));
      }
    }
    for (const definition of expanded.animations) {
      if (
        inactive.has(definition.id) ||
        !definition.enabled ||
        definition.conversion !== 'converted'
      )
        continue;
      // Outside its viewport range an animation does not play. A 'finish'
      // animation still shows its end state there: its hidden start state
      // is written into the page, and would otherwise stay.
      const outOfRange =
        !!definition.viewport &&
        (view.innerWidth < definition.viewport.min ||
          view.innerWidth > definition.viewport.max);
      if (outOfRange && definition.reducedMotion !== 'finish') continue;
      // Held still, an animation shows what its purpose needs. A toggle (a
      // menu) still works, jumping between states. One the editor authored
      // has nothing hidden in the page, so leaving it unmounted shows the
      // element as its CSS has it; an imported one ('finish') is mounted to
      // undo the start state written into the page. A scroll-linked effect
      // is decoration: its resting state is the page without it.
      const held = still() ? stillState(definition) : null;
      const scrollLinked =
        definition.trigger.kind === 'scroll' ||
        definition.trigger.kind === 'page';
      if (
        held &&
        held !== 'toggle' &&
        (definition.reducedMotion === 'authored' || scrollLinked)
      )
        continue;
      const setup = prepared.get(definition.id);
      const localCleanup: Array<() => void> = setup ? [setup.restore] : [];
      const hero = setup?.hero;
      if (hero) localCleanup.push(hero.restore);
      let timeline: Timeline | undefined;
      let native =
        nativeScroll &&
        !definition.composition &&
        definition.trigger.kind === 'scroll' &&
        !definition.trigger.smoothingMs &&
        !held &&
        !outOfRange &&
        !definition.classChanges?.length &&
        !definition.displayChanges?.length &&
        definition.tracks.every(
          (track) =>
            !track.split &&
            NATIVE_PROPERTY[track.property] !== undefined &&
            cssEase(track.ease) !== undefined,
        );
      const nativeSteps: NativeStep[] = [];
      try {
        // Resolve ALL targets before making any mutations: a failed group stays readable.
        const groups = new Map(
          definition.tracks.map((track) => [
            track.targetId,
            resolve(track.targetId),
          ]),
        );
        const triggerElements =
          'targetId' in definition.trigger
            ? resolve(definition.trigger.targetId)
            : [];
        if (triggerElements.length > 1)
          throw new Error(
            'Scroll/entry/hover triggers must identify one element per animation',
          );
        // Capture geometry before applying from-values. Reading the animated
        // trigger's bounding box on each scroll would feed its own y transform
        // back into progress and drift away from the source thresholds.
        let start: number | undefined;
        if (
          definition.trigger.kind === 'enter' ||
          definition.trigger.kind === 'scroll'
        ) {
          start = boundary(triggerElements[0]!, definition.trigger.start, hero);
          // Even the last line of a short page must be able to enter.
          if (
            definition.trigger.kind === 'enter' &&
            definition.source.adapter === 'pagesmith'
          )
            start = Math.min(start, maxScroll());
        }
        const end =
          definition.trigger.kind === 'scroll'
            ? boundary(triggerElements[0]!, definition.trigger.end, hero)
            : undefined;
        const saved = new Map<HTMLElement, string | null>();
        // Register restoration before mutations: a later target can fail after
        // earlier targets have already had their authored transforms normalized.
        localCleanup.push(() => {
          for (const [element, style] of saved) {
            if (style === null) element.removeAttribute('style');
            else element.setAttribute('style', style);
          }
        });
        for (const elements of groups.values())
          for (const element of elements) {
            if (saved.has(element)) continue;
            saved.set(element, element.getAttribute('style'));
            // Normalize authored 2D transforms to components. Appending to a matrix
            // would multiply translations/scales instead of applying GSAP's absolute values.
            const style = view.getComputedStyle(element),
              transform = style.transform;
            const transforms = definition.tracks.some(
              (t) =>
                !['opacity', 'color', 'backgroundColor'].includes(t.property) &&
                !t.property.startsWith('--') &&
                groups.get(t.targetId)?.includes(element),
            );
            if (transforms) {
              if (
                [style.translate, style.rotate, style.scale].some(
                  (v) => v && v !== 'none',
                )
              ) {
                // Native timelines write the individual CSS properties and
                // would replace a designer's tilt or offset. The JS player
                // writes transform, which composes with those properties.
                // Imported tracks can encode the same offset themselves.
                if (definition.source.adapter !== 'pagesmith')
                  throw new Error(
                    'Individual CSS transform properties require custom handling',
                  );
                native = false;
              }
              if (transform !== 'none') {
                // The native timeline adds to an authored transform where the
                // player replaces its parts, so those stay with the player.
                native = false;
                const matrix = new DOMMatrix(transform);
                const sx = Math.hypot(matrix.a, matrix.b);
                if (
                  !matrix.is2D ||
                  sx < 1e-8 ||
                  Math.abs(matrix.a * matrix.c + matrix.b * matrix.d) > 1e-5
                )
                  throw new Error(
                    'Skew/3D/singular authored transforms require custom handling',
                  );
                const sy = (matrix.a * matrix.d - matrix.b * matrix.c) / sx;
                element.style.transform = `translateX(${matrix.e}px) translateY(${matrix.f}px) rotate(${(Math.atan2(matrix.b, matrix.a) * 180) / Math.PI}deg) scaleX(${sx}) scaleY(${sy})`;
              }
            }
          }
        const splits = new Map<string, HTMLElement[]>();
        // The first track on a target and unit makes its split, so that
        // track's splitClip decides whether every track on it is masked.
        const clippedSplits = new Set<string>();
        const definitionSplits: TextSplit[] = [];
        // A slow hero image can arrive well after its position first enters
        // the viewport. The document's load listener rebuilds when it arrives.
        const opening =
          definition.composition && definition.trigger.kind === 'enter'
            ? triggerElements[0]
            : undefined;
        const photo = opening?.matches('img')
          ? (opening as HTMLImageElement)
          : opening?.querySelector('img');
        let pending = !options.manual && !!photo && !photo.complete;
        if (pending && photo) {
          photo.addEventListener('error', rebuild, { once: true });
          localCleanup.push(() => photo.removeEventListener('error', rebuild));
        }
        for (const track of definition.tracks)
          if (track.split) {
            const key = `${track.targetId}:${track.split}`;
            if (!splits.has(key)) {
              const unit = track.split;
              const parts = groups.get(track.targetId)!.flatMap((element) => {
                const split = textSplit(
                  element,
                  unit,
                  track.splitClip !== false,
                  claimedSplits,
                );
                definitionSplits.push(split);
                const elements: HTMLElement[] = split.splitter[unit];
                if (
                  unit === 'lines' &&
                  !elements.length &&
                  element.textContent?.trim()
                )
                  pending = true;
                return elements;
              });
              splits.set(key, parts);
              if (track.splitClip !== false) clippedSplits.add(key);
            }
          }
        const classChanges = (definition.classChanges ?? []).map((change) => ({
          ...change,
          elements: resolve(change.targetId).map((element) => ({
            element,
            initial: element.classList.contains(change.className),
          })),
        }));
        localCleanup.push(() => {
          for (const change of classChanges)
            for (const { element, initial } of change.elements)
              element.classList.toggle(change.className, initial);
        });
        const displayChanges = [...(definition.displayChanges ?? [])]
          .sort((a, b) => a.atMs - b.atMs)
          .map((change) => ({ ...change, elements: resolve(change.targetId) }));
        const initialDisplay = new Map<HTMLElement, string>();
        for (const change of displayChanges)
          for (const element of change.elements)
            if (!initialDisplay.has(element))
              initialDisplay.set(element, element.style.display);
        localCleanup.push(() => {
          for (const [element, display] of initialDisplay)
            element.style.display = display;
        });
        const syncClasses = () => {
          // The playhead: currentTime counts elapsed time once reversed.
          const time = timeline?.iterationCurrentTime ?? 0;
          const displays = new Map<HTMLElement, string>();
          for (const change of displayChanges)
            if (time > change.atMs || (time >= change.atMs && item.forward))
              for (const element of change.elements)
                displays.set(element, change.value);
          for (const [element, initial] of initialDisplay)
            element.style.display = displays.get(element) ?? initial;
          const state = new Map<string, boolean>();
          for (const change of [...classChanges].sort(
            (a, b) => a.atMs - b.atMs,
          )) {
            const applied =
              time > change.atMs || (time >= change.atMs && item.forward);
            change.elements.forEach(({ element, initial }, index) => {
              const key = `${change.targetId}:${index}:${change.className}`;
              const current = state.get(key) ?? initial;
              state.set(
                key,
                !applied
                  ? current
                  : change.operation === 'toggle'
                    ? !current
                    : change.operation === 'add',
              );
              element.classList.toggle(change.className, state.get(key));
            });
          }
        };
        // One-shot entrances report their state on the element, so a preview
        // capture can wait for the reveals it scrolled into view.
        const reveal =
          definition.trigger.kind === 'enter' &&
          !outOfRange &&
          !held &&
          !definition.trigger.repeat &&
          !definition.trigger.reverse
            ? triggerElements[0]
            : undefined;
        if (reveal) {
          reveal.setAttribute('data-ps-reveal', 'waiting');
          localCleanup.push(() => reveal.removeAttribute('data-ps-reveal'));
        }
        const animated = new Set<HTMLElement>();
        const riseClips = new Map<HTMLElement, string>();
        // A finished entrance hands its elements back to their stylesheet, as
        // Elementor's animation classes do. Left inline, the resting transform
        // outranked every class that moves the element later — a header's
        // hide-on-scroll never moved it. Deferred: anime.js writes its last
        // frame after onComplete.
        const finishReveal = () => {
          if (!reveal) return;
          reveal.setAttribute('data-ps-reveal', 'done');
          setTimeout(() => {
            if (destroyed || reveal.getAttribute('data-ps-reveal') !== 'done')
              return;
            for (const [element, original] of riseClips)
              element.style.clipPath = original;
            for (const element of animated) {
              const { transform } = getComputedStyle(element);
              if (transform === 'none' || new DOMMatrix(transform).isIdentity)
                element.style.removeProperty('transform');
              if (element.style.opacity === '1')
                element.style.removeProperty('opacity');
            }
          });
        };
        timeline = createTimeline({
          autoplay: false,
          loop: definition.repeat < 0 ? true : definition.repeat,
          alternate: definition.alternate,
          onUpdate: syncClasses,
          onComplete: () => {
            syncClasses();
            finishReveal();
          },
        });
        // A paused timeline renders nothing until it plays, and a delayed
        // tween not even then until its delay ends, so an entrance would show
        // until it scrolled into view. Its start opacity is applied when it
        // mounts instead; the earliest opacity tween decides it. Offsets wait
        // for the reveal, as Elementor's do: an element parked off to the
        // side would widen the page while it waits. Split parts inside their
        // own clip mask are the exception: the mask hides them and keeps the
        // page's width, so they take their earliest x/y offset too, and a
        // masked reveal is hidden until it rises.
        let steps = 0;
        // Each property in a composition has one keyframe sequence.
        // Separate timeline children can leave the outgoing value in place
        // when a fast reverse scroll lands in the hold between two steps.
        type Key = {
          at: number;
          duration: number;
          from: number | string;
          to: number | string;
          ease: ReturnType<typeof easing>;
        };
        const sequences = new Map<HTMLElement, Map<string, Key[]>>();
        const starts: Array<{
          at: number;
          element: HTMLElement;
          property: string;
          value: string | number | undefined;
          from: string | number | undefined;
        }> = [];
        for (const track of definition.tracks) {
          const elements = track.split
            ? splits.get(`${track.targetId}:${track.split}`)!
            : groups.get(track.targetId)!;
          const distances = staggerDistances(elements, track.stagger);
          const step = track.stagger
            ? track.stagger.ms /
              (track.stagger.mode === 'span' ? Math.max(1, ...distances) : 1)
            : 0;
          // An endless loop starts from rest, so it never jumps: it plays.
          const entrance =
            (definition.trigger.kind === 'enter' ||
              definition.trigger.kind === 'load') &&
            definition.repeat >= 0;
          const masked =
            !!track.split &&
            clippedSplits.has(`${track.targetId}:${track.split}`);
          elements.forEach((element, index) => {
            animated.add(element);
            // An entrance on an element the visitor already sees would make
            // it jump: it stays as painted, with none of its steps.
            if (entrance && keepVisible) {
              if (choosing && !held && !judged.has(element)) {
                judged.add(element);
                const box = element.getBoundingClientRect();
                // Allow explicitly directed media to open during initial
                // page load. A player attached later leaves it as painted.
                if (
                  box.bottom > 0 &&
                  box.top < view.innerHeight &&
                  box.width > 0 &&
                  (!opening ||
                    (view.document.readyState === 'complete' && !pending)) &&
                  Number(view.getComputedStyle(element).opacity) >= 0.5
                )
                  keepVisible.add(element);
              }
              if (keepVisible.has(element)) return;
            }
            const baseline = utils.get(element, track.property);
            let from = ownBoxPercent(
              element,
              track.property,
              resolveValue(element, track.from),
            );
            const to = ownBoxPercent(
              element,
              track.property,
              resolveValue(element, track.to),
            );
            // Lift the whole block through its resting bottom edge without
            // wrapping or splitting markup (including inline icons). Cap the
            // offset so even a short line starts appearing as soon as it moves.
            let clipPath: [string, string] | undefined;
            if (
              reveal &&
              track.clipRise &&
              track.property === 'y' &&
              !track.split &&
              typeof from === 'string' &&
              from.endsWith('px') &&
              parseFloat(from) > 0 &&
              to === '0px' &&
              view.getComputedStyle(element).clipPath === 'none'
            ) {
              from = Math.min(parseFloat(from), element.offsetHeight) + 'px';
              riseClips.set(element, element.style.clipPath);
              clipPath = [
                `inset(-100% -100% ${from} -100%)`,
                'inset(-100% -100% 0px -100%)',
              ];
            }
            const order = distances[index]!;
            starts.push({
              at: track.atMs + track.delayMs + step * order,
              element,
              property: track.property,
              value:
                track.property === 'opacity' ||
                opening ||
                (masked && (track.property === 'x' || track.property === 'y'))
                  ? from
                  : undefined,
              from,
            });
            steps++;
            if (native)
              nativeSteps.push({
                element,
                property: track.property,
                from: from ?? baseline,
                to: to ?? baseline,
                at: track.atMs + track.delayMs + step * order,
                durationMs: track.durationMs,
                ease: cssEase(track.ease)!,
              });
            if (
              definition.composition &&
              from !== undefined &&
              to !== undefined
            ) {
              const props = sequences.get(element) ?? new Map<string, Key[]>();
              const keys = props.get(track.property) ?? [];
              keys.push({
                at: track.atMs + track.delayMs + step * order,
                duration: track.durationMs,
                from,
                to,
                ease: easing(track.ease),
              });
              props.set(track.property, keys);
              sequences.set(element, props);
              return;
            }
            timeline!.add(
              element,
              {
                [track.property]:
                  from === undefined ? to! : [from, to ?? baseline],
                ...(clipPath && { clipPath }),
                duration: track.durationMs,
                delay: track.delayMs + step * order,
                ease: easing(track.ease),
              },
              track.atMs,
            );
          });
        }
        for (const [element, props] of sequences)
          for (const [property, keys] of props) {
            let end = 0;
            const keyframes = keys
              .sort((a, b) => a.at - b.at)
              .map(({ at, ...key }) => {
                const delay = at - end;
                end = at + key.duration;
                return { ...key, delay };
              });
            timeline.add(element, { [property]: keyframes }, 0);
          }
        const item: Mounted = {
          definition,
          timeline,
          trigger: triggerElements[0],
          start,
          end,
          began: false,
          forward: false,
          reveal,
          pending,
          syncClasses,
          still: !!held && held !== 'toggle',
          native:
            native &&
            definition.trigger.kind === 'scroll' &&
            playNatively(
              nativeSteps,
              timeline.duration,
              definition.trigger.clamp
                ? clampRange(start!, end!)
                : [start!, end!],
              localCleanup,
            ),
        };
        mounted.push(item);
        cleanup.push(...localCleanup);
        for (const split of definitionSplits) usedSplits.add(split);
        // Everything it moves was already on screen and stays as painted:
        // an empty timeline never completes, so it is done now.
        if (
          !steps &&
          !pending &&
          (definition.trigger.kind === 'enter' ||
            definition.trigger.kind === 'load')
        ) {
          item.began = true;
          item.forward = true;
          finishReveal();
        }
        const interactive =
          definition.trigger.kind === 'hover' ||
          definition.trigger.kind === 'click' ||
          definition.trigger.kind === 'open';
        // Hover/click end states are transient and an endless loop has none:
        // reduced motion keeps their rest state.
        if (outOfRange) {
          item.still = true;
          timeline.seek(
            definition.repeat < 0
              ? timeline.iterationDuration
              : timeline.duration,
            true,
          );
          syncClasses();
        } else if (held) {
          timeline.seek(held === 'end' ? timeline.duration : 0, true);
          syncClasses();
        } else if (
          !options.manual &&
          !pending &&
          definition.trigger.kind === 'load' &&
          !revealed.has(definition.id)
        ) {
          item.began = true;
          timeline.play();
        }
        const resume = revealed.get(definition.id);
        // Resumed mid-entrance, the playhead puts every property a step has
        // already begun on: only properties none of whose steps began yet
        // take their start.
        const begun = (start: (typeof starts)[number]) =>
          !!resume &&
          starts.some(
            (other) =>
              other.element === start.element &&
              other.property === start.property &&
              other.at <= resume.time,
          );
        if (
          (definition.trigger.kind === 'enter' ||
            definition.trigger.kind === 'load') &&
          !outOfRange &&
          !held &&
          !resume?.done
        )
          for (const start of starts
            .filter((start) => !begun(start))
            .sort((a, b) => b.at - a.at))
            if (start.value !== undefined)
              startValues.push({ ...start, value: start.value });
        // Seeking renders only the steps that have begun, so a later step
        // (a stagger, a delay) showed its element at rest until its turn,
        // then jumped to its start. In the player each element and property
        // shows its earliest step's start instead, as the native timeline's
        // fill does.
        if (
          definition.trigger.kind === 'scroll' &&
          !item.native &&
          !outOfRange &&
          !held
        ) {
          const earliest = new Map<
            HTMLElement,
            Map<string, (typeof starts)[number]>
          >();
          for (const start of starts) {
            const properties = earliest.get(start.element) ?? new Map();
            earliest.set(start.element, properties);
            const current = properties.get(start.property);
            if (!current || start.at < current.at)
              properties.set(start.property, start);
          }
          for (const properties of earliest.values())
            for (const start of properties.values())
              if (start.from !== undefined)
                startValues.push({ ...start, value: start.from });
        }
        if (resume && !outOfRange && !held) {
          item.began = true;
          item.forward = true;
          if (resume.done) {
            timeline.seek(timeline.duration, true);
            syncClasses();
            finishReveal();
          } else {
            timeline.seek(resume.time, true);
            item.reveal?.setAttribute('data-ps-reveal', 'playing');
            if (!options.manual) timeline.play();
          }
        }
        if (interactive && playedIds.has(definition.id)) {
          item.forward = true;
          timeline.seek(timeline.duration, true);
          syncClasses();
        }
        if (
          interactive &&
          !options.manual &&
          !outOfRange &&
          (!held || held === 'toggle')
        ) {
          const played = timeline,
            element = triggerElements[0]!;
          const run = (forward: boolean) => {
            item.forward = forward;
            if (still())
              played.pause().seek(forward ? played.duration : 0, true);
            else if (forward) played.play();
            else played.reverse();
            syncClasses();
          };
          if (definition.trigger.kind === 'open') {
            const isOpen = () =>
              element.classList.contains('w--open') ||
              !!element.querySelector(
                '.w-nav-button.w--open, .w-dropdown-toggle.w--open',
              );
            const observer = new view.MutationObserver(() => {
              if (isOpen() !== item.forward) run(isOpen());
            });
            observer.observe(element, {
              attributes: true,
              attributeFilter: ['class'],
              subtree: true,
            });
            cleanup.push(() => observer.disconnect());
          }
          const listeners: Array<[string, () => void]> =
            definition.trigger.kind === 'hover'
              ? [
                  ['mouseenter', () => run(true)],
                  ['mouseleave', () => run(false)],
                ]
              : definition.trigger.kind === 'click'
                ? [['click', () => run(!item.forward)]]
                : [];
          for (const [type, listener] of listeners)
            element.addEventListener(type, listener);
          cleanup.push(() => {
            for (const [type, listener] of listeners)
              element.removeEventListener(type, listener);
          });
        }
      } catch (error) {
        timeline?.revert();
        for (const fn of localCleanup.reverse()) fn();
        report(definition.id, String(error));
      }
    }
    // Reverting an element's unused later splits rewrites its markup and
    // detaches the parts its earlier splits gave this build: such an
    // element is split again from its own markup by one more build.
    const stale = new Set(
      textSplits
        .filter((split) => !usedSplits.has(split))
        .map((split) => split.element),
    );
    const resplit =
      !resplitting &&
      textSplits.some(
        (split) => usedSplits.has(split) && stale.has(split.element),
      );
    const reverted = (split: TextSplit) =>
      resplit ? stale.has(split.element) : !usedSplits.has(split);
    for (const split of [...textSplits].reverse())
      if (reverted(split)) revertSplit(split);
    textSplits = textSplits.filter((split) => !reverted(split));
    if (resplit) initialize(true);
    else {
      for (const { element, property, value } of startValues)
        utils.set(element, { [property]: value });
      if (!options.manual) scroll(continuing);
    }
  }
  let resizeFrame = 0;
  const rebuild = () => {
    if (destroyed || resizeFrame) return;
    resizeFrame = view.requestAnimationFrame(() => {
      resizeFrame = 0;
      if (!destroyed) initialize();
    });
  };
  const api = {
    get manifest() {
      return structuredClone(manifest);
    },
    diagnostics,
    /** What the selected element is to each animation: moved by it
     *  ("animates"), the element that starts it ("triggers"), or both. */
    selection(element: Element) {
      const bound = element.closest('[data-ps-animation-id]');
      if (!bound || !root.contains(bound)) return null;
      const elementId = bound.getAttribute('data-ps-animation-id')!;
      const targetIds = manifest.targets
        .filter(
          (target) =>
            target.elementIds.includes(elementId) &&
            (!target.selector ||
              bound === element ||
              withinGroup(element, bound, target.selector)),
        )
        .map((target) => target.id);
      const animations = expandManifest(manifest, site).animations.flatMap(
        (animation) => {
          const animates = [
            ...animation.tracks,
            ...(animation.classChanges ?? []),
            ...(animation.displayChanges ?? []),
          ].some((change) => targetIds.includes(change.targetId));
          const triggers =
            'targetId' in animation.trigger &&
            targetIds.includes(animation.trigger.targetId);
          if (!animates && !triggers) return [];
          const relation =
            animates && triggers ? 'both' : animates ? 'animates' : 'triggers';
          return [{ id: animation.id, relation } as const];
        },
      );
      return {
        elementId,
        cmsAnchor: bound.getAttribute('data-ps'),
        pageId: manifest.pageId,
        targetIds,
        animationIds: animations.map((animation) => animation.id),
        animations,
      };
    },
    replay(id?: string) {
      if (keepVisible) {
        keepVisible = null;
        initialize();
      }
      for (const item of mounted)
        if (!id || item.definition.id === id) {
          if (still()) item.timeline.pause().seek(item.timeline.duration, true);
          else {
            item.timeline.restart();
            if (options.manual) item.timeline.pause();
          }
        }
    },
    seek(id: string, milliseconds: number) {
      if (!Number.isFinite(milliseconds)) throw new Error('Invalid seek time');
      if (keepVisible) {
        keepVisible = null;
        initialize();
      }
      const item = mounted.find((item) => item.definition.id === id);
      if (!item) throw new Error(`Animation is not mounted: ${id}`);
      item.timeline
        .pause()
        .seek(
          Math.max(0, Math.min(item.timeline.duration, milliseconds)),
          true,
        );
    },
    get site() {
      return site ? structuredClone(site) : null;
    },
    async update(input: unknown) {
      const { validateManifest } = await loadSchema();
      const next = validateManifest(input, site); // Validate before tearing down the working state.
      if (destroyed) return;
      manifest = next;
      keepVisible = null;
      initialize();
    },
    /** A new site motion style or pattern set (an editor preview). */
    async setSite(input: unknown) {
      const { validateManifest, validateSiteMotion } = await loadSchema();
      const next = validateSiteMotion(input);
      validateManifest(manifest, next);
      if (destroyed) return;
      site = next;
      keepVisible = null;
      initialize();
    },
    async patch(patch: AnimationPatch) {
      const { applyAnimationPatch } = await loadSchema();
      const result = applyAnimationPatch(manifest, patch, site);
      await api.update(result.manifest);
      return result;
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      view.cancelAnimationFrame(frame);
      view.cancelAnimationFrame(resizeFrame);
      view.removeEventListener('scroll', scheduleScroll);
      view.removeEventListener('resize', rebuild);
      reduced.removeEventListener('change', rebuild);
      view.document.fonts?.removeEventListener('loadingdone', fontsLoaded);
      view.document.removeEventListener('load', rebuild, true);
      teardown();
      for (const split of textSplits.reverse()) revertSplit(split);
      textSplits = [];
      if (activeRoots.get(root)?.get(scope) === api)
        activeRoots.get(root)!.delete(scope);
    },
  };
  initialize();
  view.addEventListener('scroll', scheduleScroll, { passive: true });
  view.addEventListener('resize', rebuild);
  reduced.addEventListener('change', rebuild);
  view.document.fonts?.addEventListener('loadingdone', fontsLoaded);
  view.document.addEventListener('load', rebuild, true);
  if (!activeRoots.has(root)) activeRoots.set(root, new Map());
  activeRoots.get(root)!.set(scope, api);
  return api;
}

export type MotionController = ReturnType<typeof mountAnimations>;
export type MotionRegistration = {
  manifestPath: string;
  pageId: string;
  /** `page`: custom code owns this page's motion and nothing managed plays. */
  fallback: 'none' | 'page';
  controller: MotionController | null;
};
type MotionRegistry = { version: number; entries: MotionRegistration[] };

/** Lets the editor script in the preview find what plays on the page. */
export function registerMotion(entry: MotionRegistration) {
  const host = window as unknown as { __psMotion?: MotionRegistry };
  const registry = (host.__psMotion ??= {
    version: RUNTIME_VERSION,
    entries: [],
  });
  registry.entries = registry.entries.filter(
    (item) => item.manifestPath !== entry.manifestPath,
  );
  registry.entries.push(entry);
  window.dispatchEvent(new CustomEvent('ps-motion-registered'));
}

/** What a generated bootstrap runs. False when custom code owns the page. */
export function startMotion(
  manifest: unknown,
  manifestPath: string,
  fallback: 'none' | 'page' = 'none',
  /** `site.json`, as the bootstrap imports it; validated when written. */
  site: unknown = null,
) {
  const pageId = playableManifest(manifest).pageId;
  if (fallback === 'page') {
    registerMotion({ manifestPath, pageId, fallback, controller: null });
    return false;
  }
  const controller = mountAnimations(manifest, {
    site: site as SiteMotion | null,
    onDiagnostic: (detail) => console.warn('[Pagesmith motion]', detail),
  });
  registerMotion({ manifestPath, pageId, fallback, controller });
  window.addEventListener('pagehide', () => controller.destroy(), {
    once: true,
  });
  return true;
}
