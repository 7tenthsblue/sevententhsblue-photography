/**
 * Presets, the site's motion style and its patterns (#582). No Zod and no
 * app imports: the runtime plays a visitor's page with this module, and the
 * schema, the editor and the agent expand patterns through the same code.
 */
import type {
  AnimationDefinition,
  AnimationEase,
  AnimationManifest,
  AnimationTrack,
} from './manifest';

export const presetNames = [
  'fade',
  'fadeUp',
  'fadeDown',
  'fadeLeft',
  'fadeRight',
  'zoomIn',
  'zoomOut',
  'slideUp',
  'revealWords',
  'revealLines',
  'lift',
  'grow',
] as const;
export type PresetName = (typeof presetNames)[number];

export interface PresetOptions {
  durationMs?: number;
  delayMs?: number;
  ease?: AnimationEase;
  /** Travel for the moving presets; ignored by fades and zooms. */
  distance?: string;
  /** Keep a fade-up entrance above the element's resting bottom edge. */
  clipRise?: boolean;
  /** Delay between the elements of a group target or the split parts. */
  staggerMs?: number;
}

const negate = (length: string) =>
  length.startsWith('-') ? length.slice(1) : `-${length}`;

/** The tracks a preset animates on one target. Presets with a hover or click
 *  in mind (`lift`, `grow`) start from the element's own state. */
export function presetTracks(
  preset: PresetName,
  targetId: string,
  options: PresetOptions = {},
): AnimationTrack[] {
  const durationMs =
    options.durationMs ?? (preset.startsWith('reveal') ? 800 : 600);
  const common = {
    targetId,
    durationMs,
    delayMs: options.delayMs ?? 0,
    atMs: 0,
    ease: options.ease ?? ('outCubic' as AnimationEase),
    ...(options.staggerMs
      ? {
          stagger: {
            mode: 'each' as const,
            ms: options.staggerMs,
            from: 'first' as const,
          },
        }
      : {}),
  };
  const distance = options.distance ?? '24px';
  const track = (
    n: number,
    property: AnimationTrack['property'],
    from: string | number | undefined,
    to: string | number,
    extra: Partial<AnimationTrack> = {},
  ): AnimationTrack => ({
    id: `${targetId}-${preset}-${n}`.slice(0, 100),
    ...common,
    property,
    ...(from === undefined ? {} : { from }),
    to,
    ...extra,
  });
  const fade = track(0, 'opacity', 0, 1);
  switch (preset) {
    case 'fade':
      return [fade];
    case 'fadeUp':
      return [
        fade,
        track(
          1,
          'y',
          distance,
          '0px',
          options.clipRise ? { clipRise: true } : {},
        ),
      ];
    case 'fadeDown':
      return [fade, track(1, 'y', negate(distance), '0px')];
    case 'fadeLeft':
      return [fade, track(1, 'x', distance, '0px')];
    case 'fadeRight':
      return [fade, track(1, 'x', negate(distance), '0px')];
    case 'zoomIn':
      return [fade, track(1, 'scale', 0.92, 1)];
    case 'zoomOut':
      return [fade, track(1, 'scale', 1.08, 1)];
    case 'slideUp':
      return [track(0, 'y', distance, '0px')];
    case 'revealWords':
    case 'revealLines': {
      const split = preset === 'revealWords' ? 'words' : 'lines';
      const stagger = {
        mode: 'each' as const,
        ms: options.staggerMs ?? (split === 'words' ? 40 : 80),
        from: 'first' as const,
      };
      return [track(0, 'y', '100%', '0%', { split, stagger })];
    }
    case 'lift':
      return [track(0, 'y', undefined, negate(options.distance ?? '4px'))];
    case 'grow':
      return [track(0, 'scale', undefined, 1.03)];
  }
}

export type PresetTrigger = 'load' | 'enter' | 'scroll' | 'hover' | 'click';

/** A trigger with the defaults the editor and the agent start from: an
 *  entrance plays once 15% of its element is in view, a scroll effect runs
 *  while the element crosses the viewport. */
export function defaultTrigger(
  kind: PresetTrigger | 'scrollDirection' | 'page',
  targetId: string,
): AnimationDefinition['trigger'] {
  switch (kind) {
    case 'load':
    case 'scrollDirection':
    case 'page':
      return { kind };
    case 'enter':
      return {
        kind,
        targetId,
        start: { element: 0, viewport: 0.9 },
        repeat: false,
      };
    case 'scroll':
      return {
        kind,
        targetId,
        start: { element: 0, viewport: 1 },
        end: { element: 1, viewport: 0 },
        clamp: true,
      };
    case 'hover':
    case 'click':
      return { kind, targetId };
  }
}

export const timingNames = ['quick', 'standard', 'slow'] as const;
export type TimingName = (typeof timingNames)[number];

/** The site's motion system: a few named timings and the feel every pattern
 *  shares. */
export interface MotionStyle {
  timings: Record<TimingName, number>;
  ease: AnimationEase;
  /** Travel for moving patterns. */
  distance: string;
  /** Delay between the items of a group. */
  staggerMs: number;
}

/** A named motion the site reuses: "section entrance", "card stagger". */
export interface MotionPattern {
  id: string;
  label: string;
  preset: PresetName;
  trigger: PresetTrigger;
  timing: TimingName;
  delayMs?: number;
  /** Overrides of the style for this pattern only. */
  ease?: AnimationEase;
  distance?: string;
  /** Keep a fade-up entrance above the element's resting bottom edge. */
  clipRise?: boolean;
  staggerMs?: number;
}

/** `src/animations/site.json`: what every animated page loads. */
export interface SiteMotion {
  version: 1;
  revision: number;
  style: MotionStyle;
  patterns: MotionPattern[];
  /** Site-wide motion off; see `stillState` for what each animation shows. */
  motionOff?: boolean;
  /** Bumped by every page save that starts using a pattern, so a pattern
   *  save planned before it cannot commit past a use it never saw. */
  consumers?: number;
}

/** An animation that plays a site pattern instead of its own steps. */
export interface PatternReference {
  id: string;
  /** What moves; a group target animates its items one after another. */
  targetId: string;
  /** What starts it, when not the moved element (a group's container). */
  triggerTargetId?: string;
  /** Added to the pattern's delay, to sequence elements in a section. */
  delayMs?: number;
}

export const motionStyles = {
  // Entrances accelerate into the move and settle without overshooting.
  // Keep the quick interaction timing independent of that longer travel.
  calm: {
    timings: { quick: 300, standard: 1400, slow: 1600 },
    ease: 'cubic-bezier(0.25, 0.14, 0.18, 1)',
    distance: '80px',
    staggerMs: 120,
  },
  crisp: {
    timings: { quick: 250, standard: 1200, slow: 1400 },
    ease: 'cubic-bezier(0.21, 0.18, 0.22, 1)',
    distance: '80px',
    staggerMs: 100,
  },
  lively: {
    timings: { quick: 220, standard: 1250, slow: 1500 },
    ease: 'cubic-bezier(0.26, 0.1, 0.16, 1)',
    distance: '104px',
    staggerMs: 90,
  },
} as const satisfies Record<string, MotionStyle>;
export type MotionStyleName = keyof typeof motionStyles;

/** The patterns a site starts with. Hero text moves without fading: a fade
 *  from 0 hides the largest element from LCP. */
export const defaultPatterns: MotionPattern[] = [
  {
    id: 'section-entrance',
    clipRise: true,
    label: 'Section entrance',
    preset: 'fadeUp',
    trigger: 'enter',
    timing: 'standard',
  },
  {
    id: 'card-stagger',
    label: 'Card stagger',
    preset: 'fadeUp',
    trigger: 'enter',
    timing: 'standard',
  },
  {
    id: 'hero-text',
    label: 'Hero text',
    preset: 'slideUp',
    trigger: 'load',
    timing: 'slow',
  },
  {
    id: 'hero-media',
    label: 'Hero media',
    preset: 'fade',
    trigger: 'load',
    timing: 'slow',
    delayMs: 150,
  },
  {
    id: 'image-reveal',
    label: 'Image reveal',
    preset: 'zoomIn',
    trigger: 'enter',
    timing: 'slow',
  },
  {
    id: 'heading-reveal',
    label: 'Heading reveal',
    preset: 'revealLines',
    trigger: 'enter',
    timing: 'slow',
  },
  {
    id: 'hover-lift',
    label: 'Hover lift',
    preset: 'lift',
    distance: '4px',
    trigger: 'hover',
    timing: 'quick',
    ease: 'outQuad',
  },
  {
    id: 'hover-grow',
    label: 'Hover grow',
    preset: 'grow',
    trigger: 'hover',
    timing: 'quick',
    ease: 'outQuad',
  },
];

export function defaultSiteMotion(
  style: MotionStyleName = 'crisp',
): SiteMotion {
  return {
    version: 1,
    revision: 0,
    style: structuredClone(motionStyles[style]),
    patterns: structuredClone(defaultPatterns),
  };
}

/** A pattern reference as the steps it plays. The one place patterns are
 *  interpreted: the runtime, the preview, validation and Customise all call
 *  it. A reference to a missing pattern expands to no steps; validation
 *  refuses it when the file is written. */
export function expandAnimation(
  animation: AnimationDefinition,
  site: SiteMotion | null | undefined,
  isGroup: (targetId: string) => boolean,
): AnimationDefinition {
  const ref = animation.pattern;
  if (!ref) return animation;
  const pattern = site?.patterns.find((p) => p.id === ref.id);
  const {
    classChanges: _classes,
    displayChanges: _displays,
    ...rest
  } = animation;
  if (!site || !pattern) return { ...rest, tracks: [] };
  const triggerTarget = ref.triggerTargetId ?? ref.targetId;
  return {
    ...rest,
    // Per-element trigger points stay while the pattern keeps its kind.
    trigger:
      animation.trigger.kind === pattern.trigger &&
      (!('targetId' in animation.trigger) ||
        animation.trigger.targetId === triggerTarget)
        ? animation.trigger
        : defaultTrigger(pattern.trigger, triggerTarget),
    tracks: presetTracks(pattern.preset, ref.targetId, {
      durationMs: site.style.timings[pattern.timing],
      delayMs: (pattern.delayMs ?? 0) + (ref.delayMs ?? 0),
      ease: pattern.ease ?? site.style.ease,
      distance: pattern.distance ?? site.style.distance,
      clipRise: pattern.clipRise,
      staggerMs: isGroup(ref.targetId)
        ? (pattern.staggerMs ?? site.style.staggerMs)
        : pattern.staggerMs,
    }),
    repeat: 0,
    alternate: false,
    reducedMotion: 'authored',
  };
}

export function expandManifest(
  manifest: AnimationManifest,
  site: SiteMotion | null | undefined,
): AnimationManifest {
  if (!manifest.animations.some((animation) => animation.pattern))
    return manifest;
  const groups = new Set(
    manifest.targets.filter((t) => t.selector).map((t) => t.id),
  );
  return {
    ...manifest,
    animations: manifest.animations.map((animation) =>
      expandAnimation(animation, site, (id) => groups.has(id)),
    ),
  };
}

/** Pattern IDs a manifest refers to. */
export const patternsUsed = (manifest: AnimationManifest) =>
  new Set(
    manifest.animations.flatMap((animation) =>
      animation.pattern ? [animation.pattern.id] : [],
    ),
  );

/** What an animation shows when it may not move (motion off, or reduced
 *  motion for an animation that does not run its motion then), by purpose:
 *  - entrances (`load`, `enter`) their finished, visible state;
 *  - decorative hover, scroll-linked effects and loops their resting state;
 *  - functional toggles (`click`, `open`) keep their state and switch
 *    instantly;
 *  - hide-on-scroll navigation (`scrollDirection`) stays visible. */
export function stillState(
  animation: Pick<AnimationDefinition, 'trigger' | 'repeat'>,
): 'end' | 'rest' | 'toggle' {
  const kind = animation.trigger.kind;
  if (kind === 'click' || kind === 'open') return 'toggle';
  if (animation.repeat < 0) return 'rest';
  if (kind === 'load' || kind === 'enter') return 'end';
  return 'rest';
}
