import { z } from 'zod';

import {
  type PresetName,
  type SiteMotion,
  defaultTrigger,
  expandAnimation,
  expandManifest,
  motionStyles,
  presetNames,
  presetTracks,
  timingNames,
} from './patterns';

export {
  defaultTrigger,
  expandManifest,
  presetNames,
  presetTracks,
  type PresetName,
  type SiteMotion,
};

export const ANIMATION_VERSION = 1 as const;
/** Bumped whenever the copied runtime and schema change what a site can play
 *  or what the editor can ask of it. */
export const RUNTIME_VERSION = 19;
const Id = z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/);
const Time = z.number().finite().min(0).max(600_000);
// Colours may reference a custom property; the runtime resolves it on the element.
const COLOR =
  /^(?:#[\da-f]{3,8}|(?:rgb|hsl)a?\([\d\s.,%/deg]+\)|var\(--[\w-]+\))$/i;
const Value = z.union([
  z.number().finite(),
  z.string().regex(/^-?(?:\d+\.?\d*|\.\d+)(?:px|%|rem|em|vh|vw|deg|rad)$/),
  z.string().regex(COLOR),
]);
export const properties = [
  'opacity',
  'x',
  'y',
  'scale',
  'scaleX',
  'scaleY',
  'rotate',
  'color',
  'backgroundColor',
  'width',
  'height',
  'skewX',
  'skewY',
] as const;
export const eases = [
  'linear',
  // CSS's default `ease`, which Elementor's entrance transitions use.
  'ease',
  'inQuad',
  'outQuad',
  'inOutQuad',
  'inCubic',
  'outCubic',
  'inOutCubic',
  'inQuart',
  'outQuart',
  'inOutQuart',
  'inQuint',
  'outQuint',
  'inOutQuint',
  ...(['Back', 'Bounce', 'Circ', 'Elastic', 'Expo', 'Sine'] as const).flatMap(
    (name) => [`in${name}`, `out${name}`, `inOut${name}`] as const,
  ),
] as const;
/** `cubic-bezier(x1, y1, x2, y2)`, as CSS writes it; x values stay in 0–1. */
const CUBIC_BEZIER =
  /^cubic-bezier\(\s*(?:0(?:\.\d+)?|1(?:\.0+)?|\.\d+)\s*,\s*-?(?:\d+\.?\d*|\.\d+)\s*,\s*(?:0(?:\.\d+)?|1(?:\.0+)?|\.\d+)\s*,\s*-?(?:\d+\.?\d*|\.\d+)\s*\)$/;
const Ease = z.union([z.enum(eases), z.string().regex(CUBIC_BEZIER)]);
export type AnimationEase = z.infer<typeof Ease>;
export function parseCubicBezier(ease: string) {
  if (!CUBIC_BEZIER.test(ease)) return null;
  const points = ease.slice(13, -1).split(',').map(Number);
  return points as [number, number, number, number];
}
const Stagger = z
  .object({
    mode: z.enum(['each', 'span']),
    ms: Time,
    from: z.enum(['first', 'last']),
    /** GSAP's grid "auto": columns end where the first row wraps; delays
     *  follow the distance along one axis instead of the element order. */
    grid: z.literal('auto').optional(),
    axis: z.enum(['x', 'y']).optional(),
  })
  .strict()
  .refine((s) => (s.grid === undefined) === (s.axis === undefined), {
    message: 'A grid stagger needs an axis',
  });
const Threshold = z
  .object({
    element: z.number().min(0).max(1),
    viewport: z.number().min(-2).max(2),
  })
  .strict();
const Trigger = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('load') }).strict(),
  z
    .object({
      kind: z.literal('enter'),
      targetId: Id,
      start: Threshold,
      repeat: z.boolean(),
      /** Play backwards when scrolling back above the start (leaveBack). */
      reverse: z.boolean().optional(),
    })
    .strict(),
  // Progress through the whole document's scroll range (Elementor's `page`
  // scroll-effect basis).
  z.object({ kind: z.literal('page') }).strict(),
  z
    .object({
      kind: z.literal('scroll'),
      targetId: Id,
      start: Threshold,
      end: Threshold,
      clamp: z.boolean(),
      /** GSAP numeric scrub: time for progress to catch up with the scroll position. */
      smoothingMs: z.number().min(0).max(10_000).optional(),
    })
    .strict(),
  // Plays forward while the pointer is over the element and reverses on leave.
  z.object({ kind: z.literal('hover'), targetId: Id }).strict(),
  // Each click alternates between playing forward and reversing.
  z.object({ kind: z.literal('click'), targetId: Id }).strict(),
  // Plays forward while the page scrolls down and reverses when it scrolls up
  // (a header that hides on the way down).
  z.object({ kind: z.literal('scrollDirection') }).strict(),
  // Plays forward while a Webflow dropdown or navbar is open (w--open on the
  // element or its toggle) and reverses when it closes.
  z.object({ kind: z.literal('open'), targetId: Id }).strict(),
]);
/** A CSS property, or a custom property (`--name`) the page's CSS reads. */
const TrackProperty = z.union([
  z.enum(properties),
  z.string().regex(/^--[\w-]{1,100}$/),
]);
/** The window widths, in CSS pixels, an animation plays at. */
const Viewport = z
  .object({ min: z.number().min(0), max: z.number().min(0) })
  .strict()
  .refine((v) => v.max >= v.min);
const Track = z
  .object({
    id: Id,
    targetId: Id,
    property: TrackProperty,
    from: Value.optional(),
    to: Value.optional(),
    durationMs: Time,
    delayMs: Time,
    atMs: Time,
    ease: Ease,
    stagger: Stagger.optional(),
    split: z.enum(['words', 'chars', 'lines']).optional(),
    /** Clip each split part to its own box (a text mask). Defaults to true. */
    splitClip: z.boolean().optional(),
    clipRise: z.boolean().optional(),
  })
  .strict()
  .superRefine((track, ctx) => {
    if (track.from === undefined && track.to === undefined)
      ctx.addIssue({
        code: 'custom',
        message: 'A track needs a from or to value',
      });
    const colorProperty =
      track.property === 'color' || track.property === 'backgroundColor';
    for (const value of [track.from, track.to]) {
      if (value === undefined || track.property.startsWith('--')) continue;
      if (colorProperty !== (typeof value === 'string' && COLOR.test(value))) {
        ctx.addIssue({
          code: 'custom',
          message: colorProperty
            ? `${track.property} requires a colour`
            : `${track.property} cannot take a colour`,
        });
        continue;
      }
      if (colorProperty) continue;
      if (
        typeof value === 'string' &&
        (track.property === 'rotate'
          ? !/(?:deg|rad)$/.test(value)
          : ['x', 'y'].includes(track.property) && /(?:deg|rad)$/.test(value))
      )
        ctx.addIssue({
          code: 'custom',
          message: `Invalid unit for ${track.property}`,
        });
      if (
        (track.property === 'opacity' || track.property.startsWith('scale')) &&
        typeof value !== 'number'
      )
        ctx.addIssue({
          code: 'custom',
          message: `${track.property} requires a number`,
        });
      if (
        track.property === 'opacity' &&
        typeof value === 'number' &&
        (value < 0 || value > 1)
      )
        ctx.addIssue({ code: 'custom', message: 'Opacity must be 0–1' });
    }
  });
export const heroCompositionNames = [
  'shrinkingHero',
  'slidingWordmark',
  'expandingFrame',
  'maskedMedia',
  'circleReveal',
] as const;
export const isHeroComposition = (name: string) =>
  heroCompositionNames.some((kind) => kind === name);
const isOpeningReveal = (name: string) =>
  name === 'expandingFrame' || name === 'circleReveal';
export const compositionNames = [
  ...heroCompositionNames,
  'wordSwap',
  'spotlight',
  'chapters',
  'expand',
  'gallery',
] as const;
const Composition = z
  .object({
    kind: z.enum(compositionNames),
    count: z.number().int().min(1).max(4),
  })
  .strict()
  .refine(
    ({ kind, count }) =>
      kind === 'expand' || isHeroComposition(kind) ? count === 1 : count >= 2,
    'Use count 1 for a hero or expand and two to four beats for a sequence',
  );

export const AnimationSchema = z
  .object({
    id: Id,
    label: z.string().max(200),
    enabled: z.boolean(),
    conversion: z.enum(['converted', 'unsupported', 'custom', 'disabled']),
    verification: z.enum(['unverified', 'verified', 'failed']),
    reason: z.string().max(2000).optional(),
    source: z
      .object({
        url: z.string().max(2048),
        location: z.string().max(500),
        adapter: z.string().max(100),
        fingerprint: z.string().max(100),
      })
      .strict(),
    trigger: Trigger,
    composition: Composition.optional(),
    /** Extra iterations; -1 repeats forever (GSAP's convention). */
    repeat: z.number().int().min(-1).max(100),
    alternate: z.boolean(),
    reducedMotion: z.enum(['authored', 'finish']),
    viewport: Viewport.optional(),
    tracks: z.array(Track).max(500),
    /** Classes switched on at a timeline position and back when it reverses. */
    classChanges: z
      .array(
        z
          .object({
            targetId: Id,
            atMs: Time,
            className: z.string().regex(/^[\w-]{1,100}$/),
            operation: z.enum(['toggle', 'add', 'remove']),
          })
          .strict(),
      )
      .max(100)
      .optional(),
    /** `display` values switched at a timeline position, like classChanges. */
    displayChanges: z
      .array(
        z
          .object({
            targetId: Id,
            atMs: Time,
            value: z.enum([
              'none',
              'block',
              'flex',
              'grid',
              'inline-block',
              'inline',
              'inline-flex',
            ]),
          })
          .strict(),
      )
      .max(100)
      .optional(),
    userModified: z.boolean().default(false),
    /** Plays a site pattern (`site.json`); its steps come from the pattern. */
    pattern: z
      .object({
        id: Id,
        targetId: Id,
        triggerTargetId: Id.optional(),
        delayMs: Time.optional(),
      })
      .strict()
      .optional(),
  })
  .strict();
/** Matches repeated items inside a group container: tags, classes and
 *  attribute tests, combined with descendant or child combinators. */
const GROUP_SELECTOR =
  /^(?:[a-z][a-z0-9-]*|\*)?(?:\.[\w-]+|\[[\w-]+(?:[~|^$*]?="[^"\\\]]*")?\])*(?:\s*>?\s*(?:[a-z][a-z0-9-]*|\*)?(?:\.[\w-]+|\[[\w-]+(?:[~|^$*]?="[^"\\\]]*")?\])*)*$/i;
const Target = z
  .object({
    id: Id,
    elementIds: z.array(Id).min(1).max(1000),
    sourceSelector: z.string().max(1000),
    /** A group target: each element ID names a container, and the target is
     *  every match of this selector inside it, in document order. Repeated
     *  components carry no animation ID of their own. */
    selector: z
      .string()
      .min(1)
      .max(200)
      .regex(GROUP_SELECTOR, 'Unsupported group selector')
      .optional(),
  })
  .strict();
export type AnimationTarget = z.infer<typeof Target>;
const ManifestSchema = z
  .object({
    version: z.literal(ANIMATION_VERSION),
    renderer: z.literal('animejs-4.5'),
    revision: z.number().int().min(0),
    pageId: Id,
    targets: z.array(Target).max(1000),
    animations: z.array(AnimationSchema).max(500),
    /** Motion off for this page; see `stillState` in patterns.ts. */
    motionOff: z.boolean().optional(),
  })
  .strict();
export type AnimationManifest = z.infer<typeof ManifestSchema>;
export type AnimationDefinition = AnimationManifest['animations'][number];
export type AnimationTrack = AnimationDefinition['tracks'][number];

const MotionPatternSchema = z
  .object({
    id: Id,
    label: z.string().min(1).max(100),
    preset: z.enum(presetNames),
    trigger: z.enum(['load', 'enter', 'scroll', 'hover', 'click']),
    timing: z.enum(timingNames),
    delayMs: Time.optional(),
    ease: Ease.optional(),
    distance: z
      .string()
      .regex(/^-?(?:\d+\.?\d*|\.\d+)(?:px|%|rem|em|vh|vw)$/)
      .optional(),
    staggerMs: Time.optional(),
    clipRise: z.boolean().optional(),
  })
  .strict();
const Timings = z.object({ quick: Time, standard: Time, slow: Time }).strict();
const MotionStyleSchema = z
  .object({
    timings: Timings.refine(
      (t) => t.quick <= t.standard && t.standard <= t.slow,
      {
        message: 'Timings go from quick to slow',
      },
    ),
    ease: Ease,
    distance: z.string().regex(/^-?(?:\d+\.?\d*|\.\d+)(?:px|%|rem|em|vh|vw)$/),
    staggerMs: Time,
  })
  .strict();
const SiteMotionSchema = z
  .object({
    version: z.literal(1),
    revision: z.number().int().min(0),
    style: MotionStyleSchema,
    patterns: z.array(MotionPatternSchema).max(100),
    motionOff: z.boolean().optional(),
    consumers: z.number().int().min(0).optional(),
  })
  .strict();

export function validateSiteMotion(input: unknown): SiteMotion {
  const site = SiteMotionSchema.parse(input);
  const ids = site.patterns.map((p) => p.id);
  if (new Set(ids).size !== ids.length)
    throw new Error('Duplicate pattern IDs');
  return site;
}

export function canonicalSiteMotion(input: unknown): string {
  return `${JSON.stringify(validateSiteMotion(input), null, 2)}\n`;
}

const SiteChange = z.discriminatedUnion('op', [
  // A starting style (calm, crisp, lively), replacing the current one.
  z
    .object({
      op: z.literal('useStyle'),
      style: z.enum(['calm', 'crisp', 'lively']),
    })
    .strict(),
  z
    .object({
      op: z.literal('setStyle'),
      timings: Timings.partial().optional(),
      ease: Ease.optional(),
      distance: MotionStyleSchema.shape.distance.optional(),
      staggerMs: Time.optional(),
    })
    .strict(),
  // Adds a pattern, or replaces the one with the same ID.
  z
    .object({ op: z.literal('setPattern'), pattern: MotionPatternSchema })
    .strict(),
  // Renames a pattern; every page that uses it follows in the same save.
  z
    .object({
      op: z.literal('renamePattern'),
      from: Id,
      to: Id,
      label: MotionPatternSchema.shape.label.optional(),
    })
    .strict(),
  z.object({ op: z.literal('deletePattern'), id: Id }).strict(),
  z.object({ op: z.literal('setSiteMotion'), motionOff: z.boolean() }).strict(),
]);
export type SiteMotionChange = z.infer<typeof SiteChange>;
export const SiteMotionPatchSchema = z
  .object({
    baseRevision: z.number().int().min(0),
    changes: z.array(SiteChange).min(1).max(50),
  })
  .strict();
export type SiteMotionPatch = z.infer<typeof SiteMotionPatchSchema>;
const SiteMotionUndoSchema = z
  .object({
    baseRevision: z.number().int().min(0),
    /** The site motion before the save, revision aside. */
    previous: SiteMotionSchema.omit({ revision: true }),
    /** Renames the save made, newest first, to apply in reverse. */
    renames: z.array(z.object({ from: Id, to: Id }).strict()).max(50),
  })
  .strict();
export type SiteMotionUndo = z.infer<typeof SiteMotionUndoSchema>;

/**
 * A site motion save. Returns the next site motion, the pattern renames the
 * pages that use them must follow, and which patterns changed (`style` when
 * every pattern use is affected). Deleting a pattern that pages still use is
 * the caller's check: only it can see the pages.
 */
export function applySiteMotionPatch(input: unknown, patchInput: unknown) {
  const before = validateSiteMotion(input),
    patch = SiteMotionPatchSchema.parse(patchInput);
  if (before.revision !== patch.baseRevision)
    throw new Error('Stale motion style revision; reload before editing');
  const next = structuredClone(before);
  const renames: Array<{ from: string; to: string }> = [];
  const changed = new Set<string>(),
    deleted = new Set<string>();
  let style = false;
  const find = (id: string) => {
    const index = next.patterns.findIndex((p) => p.id === id);
    if (index < 0) throw new Error(`Unknown motion pattern: ${id}`);
    return index;
  };
  for (const change of patch.changes)
    switch (change.op) {
      case 'useStyle':
        next.style = structuredClone(motionStyles[change.style]);
        style = true;
        break;
      case 'setStyle': {
        const { op: _op, timings, ...rest } = change;
        next.style = {
          ...next.style,
          ...Object.fromEntries(
            Object.entries(rest).filter(([, value]) => value !== undefined),
          ),
          timings: { ...next.style.timings, ...timings },
        };
        style = true;
        break;
      }
      case 'setPattern': {
        const index = next.patterns.findIndex(
          (p) => p.id === change.pattern.id,
        );
        if (index >= 0) next.patterns[index] = change.pattern;
        else next.patterns.push(change.pattern);
        changed.add(change.pattern.id);
        break;
      }
      case 'renamePattern': {
        const index = find(change.from);
        if (next.patterns.some((p) => p.id === change.to))
          throw new Error(`Motion pattern ${change.to} already exists`);
        next.patterns[index] = {
          ...next.patterns[index]!,
          id: change.to,
          ...(change.label ? { label: change.label } : {}),
        };
        renames.push({ from: change.from, to: change.to });
        changed.add(change.to);
        break;
      }
      case 'deletePattern':
        next.patterns.splice(find(change.id), 1);
        deleted.add(change.id);
        break;
      case 'setSiteMotion':
        if (change.motionOff) next.motionOff = true;
        else delete next.motionOff;
        break;
    }
  next.revision++;
  const { revision: _revision, ...previous } = before;
  return {
    site: validateSiteMotion(next),
    renames,
    changed,
    deleted,
    style,
    undo: {
      baseRevision: next.revision,
      previous,
      renames: [...renames].reverse(),
    } satisfies SiteMotionUndo,
  };
}

export function undoSiteMotionPatch(input: unknown, undoInput: unknown) {
  const current = validateSiteMotion(input),
    undo = SiteMotionUndoSchema.parse(undoInput);
  if (current.revision !== undo.baseRevision)
    throw new Error('Stale motion style undo');
  return {
    site: validateSiteMotion({
      ...undo.previous,
      revision: current.revision + 1,
    }),
    renames: undo.renames.map(({ from, to }) => ({ from: to, to: from })),
  };
}

/** A page manifest with its pattern uses renamed. */
export function renamePatternUses(
  manifest: AnimationManifest,
  renames: Array<{ from: string; to: string }>,
): AnimationManifest {
  if (!renames.length) return manifest;
  return {
    ...manifest,
    animations: manifest.animations.map((animation) => {
      if (!animation.pattern) return animation;
      const id = renames.reduce(
        (current, { from, to }) => (current === from ? to : current),
        animation.pattern.id,
      );
      return id === animation.pattern.id
        ? animation
        : { ...animation, pattern: { ...animation.pattern, id } };
    }),
  };
}

/**
 * Checks a manifest as it plays: pattern references are expanded with the
 * site's patterns first, so a pattern's steps count for ownership and
 * targets. Returns the manifest as stored, references unexpanded.
 */
export function validateManifest(
  input: unknown,
  site?: SiteMotion | null,
): AnimationManifest {
  const stored = ManifestSchema.parse(input);
  for (const animation of stored.animations) {
    const ref = animation.pattern;
    if (!ref) continue;
    if (!site?.patterns.some((p) => p.id === ref.id))
      throw new Error(`Unknown motion pattern: ${ref.id} (${animation.id})`);
    for (const id of [ref.targetId, ref.triggerTargetId])
      if (id && !stored.targets.some((t) => t.id === id))
        throw new Error(`Missing pattern target: ${id}`);
  }
  const manifest = expandManifest(stored, site);
  const unique = (ids: string[], label: string) => {
    if (new Set(ids).size !== ids.length)
      throw new Error(`Duplicate ${label} IDs`);
  };
  unique(
    manifest.targets.map((t) => t.id),
    'target',
  );
  unique(
    manifest.animations.map((a) => a.id),
    'animation',
  );
  const targets = new Map(manifest.targets.map((t) => [t.id, t]));
  for (const t of manifest.targets) unique(t.elementIds, 'element');
  const claims = new Map<string, AnimationDefinition[]>();
  // Animations limited to disjoint viewport ranges never run together, and a
  // hover or click effect is transient: the newest tween takes the property,
  // as it does on the source site.
  const interactive = (a: AnimationDefinition) =>
    ['hover', 'click', 'scrollDirection', 'open'].includes(a.trigger.kind);
  const overlaps = (a: AnimationDefinition, b: AnimationDefinition) =>
    !interactive(a) &&
    !interactive(b) &&
    (a.viewport?.min ?? 0) <= (b.viewport?.max ?? Infinity) &&
    (b.viewport?.min ?? 0) <= (a.viewport?.max ?? Infinity);
  let totalTweens = 0;
  for (const a of manifest.animations) {
    unique(
      a.tracks.map((t) => t.id),
      'track',
    );
    if (a.composition) {
      const expected = isOpeningReveal(a.composition.kind) ? 'enter' : 'scroll';
      if (a.trigger.kind !== expected || a.pattern)
        throw new Error(
          `The ${a.composition.kind} composition needs trigger kind "${expected}" and its own tracks: ${a.id}`,
        );
    }
    if ('targetId' in a.trigger && !targets.has(a.trigger.targetId))
      throw new Error(`Missing trigger target: ${a.id}`);
    if (
      a.conversion === 'converted' &&
      !a.tracks.length &&
      !a.classChanges?.length &&
      !a.displayChanges?.length
    )
      throw new Error(`Converted animation has no tracks: ${a.id}`);
    for (const change of [
      ...(a.classChanges ?? []),
      ...(a.displayChanges ?? []),
    ])
      if (!targets.has(change.targetId))
        throw new Error(`Missing class target: ${change.targetId}`);
    for (const t of a.tracks) {
      const target = targets.get(t.targetId);
      if (!target) throw new Error(`Missing track target: ${t.targetId}`);
      totalTweens += target.elementIds.length;
      if (totalTweens > 10_000)
        throw new Error('Animation target/track budget exceeded');
      if (!a.enabled || !['converted', 'custom'].includes(a.conversion))
        continue;
      for (const containerId of target.elementIds) {
        const elementId = target.selector
          ? `${containerId} ${target.selector}`
          : containerId;
        // Scale conflicts with its axis-specific forms; splitting changes ownership of the entire text subtree.
        const property = t.split
          ? 'text'
          : t.property.startsWith('scale')
            ? 'scale'
            : t.property;
        const key = `${elementId}:${property}`;
        const owners = claims.get(key) ?? [];
        const owner = owners.find((o) => o.id !== a.id && overlaps(o, a));
        if (owner)
          throw new Error(
            `Conflicting animation ownership: ${owner.id} and ${a.id} on ${key}`,
          );
        if (!owners.includes(a)) claims.set(key, [...owners, a]);
      }
    }
  }
  return stored;
}

export function canonicalManifest(
  input: unknown,
  site?: SiteMotion | null,
): string {
  const canonical = (value: unknown): unknown =>
    Array.isArray(value)
      ? value.map(canonical)
      : value && typeof value === 'object'
        ? Object.fromEntries(
            Object.entries(value)
              .sort(([a], [b]) => a.localeCompare(b))
              .map(([k, v]) => [k, canonical(v)]),
          )
        : value;
  return (
    JSON.stringify(canonical(validateManifest(input, site)), null, 2) + '\n'
  );
}

/** No historical versions exist yet. Never guess how to migrate an unknown version. */
export function migrateManifest(input: unknown): AnimationManifest {
  return validateManifest(input);
}

export const animationCapabilities = {
  version: ANIMATION_VERSION,
  properties: {
    opacity: { type: 'number', unit: 'ratio', min: 0, max: 1 },
    x: { type: 'length', units: ['px', '%', 'rem', 'em', 'vh', 'vw'] },
    y: { type: 'length', units: ['px', '%', 'rem', 'em', 'vh', 'vw'] },
    scale: { type: 'number', unit: 'ratio' },
    scaleX: { type: 'number', unit: 'ratio' },
    scaleY: { type: 'number', unit: 'ratio' },
    rotate: { type: 'angle', units: ['deg', 'rad'] },
  },
  track: {
    durationMs: {
      type: 'number',
      unit: 'ms',
      min: 0,
      max: 600_000,
      control: 'duration',
    },
    delayMs: {
      type: 'number',
      unit: 'ms',
      min: 0,
      max: 600_000,
      control: 'duration',
    },
    atMs: {
      type: 'number',
      unit: 'ms',
      min: 0,
      max: 600_000,
      control: 'duration',
    },
    ease: {
      type: 'enum',
      values: eases,
      custom: 'cubic-bezier',
      control: 'easing',
    },
    stagger: { type: 'stagger', modes: ['each', 'span'], unit: 'ms' },
    from: { type: 'property-value' },
    to: { type: 'property-value' },
  },
  animation: {
    enabled: { type: 'boolean' },
    trigger: {
      type: 'trigger',
      kinds: ['load', 'enter', 'scroll', 'hover', 'click'],
    },
    preset: { type: 'enum', values: presetNames },
  },
  custom: { editable: false },
} as const;

const Length = z.string().regex(/^-?(?:\d+\.?\d*|\.\d+)(?:px|%|rem|em|vh|vw)$/);
const PresetOptionsSchema = z
  .object({
    durationMs: Time.optional(),
    delayMs: Time.optional(),
    ease: Ease.optional(),
    /** Travel for the moving presets; ignored by fades and zooms. */
    distance: Length.optional(),
    /** Delay between the elements of a group target or the split parts. */
    staggerMs: Time.optional(),
    clipRise: z.boolean().optional(),
  })
  .strict();
export type { PresetOptions } from './patterns';

/** Signature scenes: a whole animation (trigger, steps and playback) in one
 *  change, for the moments that set a crafted site apart. */
export const sceneNames = [
  'heroExit',
  'imageSettle',
  'parallax',
  'kineticDrift',
  'litWords',
  'ticker',
  'pinnedGrow',
  'pinnedReveal',
  'pinnedSteps',
  'pinnedColour',
  'pinnedPan',
  'turnGrow',
  'wipe',
] as const;
export type SceneName = (typeof sceneNames)[number];
/** Pinned scenes go on a tall wrapper; what they move is its sticky child,
 *  marked with this attribute. */
export const PIN_SELECTOR = '[data-ps-pin]';
export const isPinnedScene = (scene: SceneName) => scene.startsWith('pinned');
/** What a pinned scene moves inside its wrapper: the sticky child, or the
 *  steps or the wide row held in it. */
export const sceneInnerSelector = (scene: SceneName) =>
  scene === 'pinnedSteps'
    ? `${PIN_SELECTOR} [data-ps-step]`
    : scene === 'pinnedPan'
      ? `${PIN_SELECTOR} [data-ps-pan]`
      : PIN_SELECTOR;
const SceneOptionsSchema = z
  .object({
    /** A first-screen accent has no trip up the page before it is seen. */
    hero: z.boolean().optional(),
    /** Travel: heroExit's rise, parallax's drift, kineticDrift's slide,
     *  pinnedReveal's and pinnedSteps' rise, pinnedPan's slide, where a
     *  wipe ends (-101% to leave by the left). */
    distance: Length.optional(),
    /** ticker: one full cycle. */
    durationMs: Time.optional(),
    /** turnGrow: how far it turns each way. */
    angle: z
      .string()
      .regex(/^(?:\d+\.?\d*|\.\d+)deg$/)
      .optional(),
    /** pinnedColour: the backgrounds in order, the first matching the CSS. */
    colors: z.array(z.string().regex(COLOR)).min(2).max(4).optional(),
  })
  .strict();

/** Keep the moving part inside the visible pass. On a full-height hero
 *  clamp starts at page top and the effect settles with 45% still visible.
 *  Measure the actual accent so an image below the copy on mobile can
 *  enter the screen before it moves. Save normal, editable scroll points. */
const crossing = (targetId: string, hero = false) =>
  ({
    kind: 'scroll',
    targetId,
    start: { element: 0.15, viewport: 0.85 },
    end: hero
      ? { element: 0.55, viewport: 0 }
      : { element: 0.8, viewport: 0.2 },
    clamp: true,
    smoothingMs: hero ? 180 : 240,
  }) as const;

/**
 * The background of a pinnedSteps screen, turning to the next colour as each
 * step comes forward (one colour per step, the first the CSS background).
 */
export function stepColourAnimation(
  targetId: string,
  screenTargetId: string,
  colors: string[],
) {
  const base = sceneAnimation(
    'pinnedColour',
    targetId,
    { colors },
    screenTargetId,
  );
  // The steps share a 650 ms span from 100 ms, as in pinnedSteps: each turn
  // starts as its step arrives, and the last colour holds to the end.
  const turns = colors.length - 1;
  const arrives = (i: number) => Math.round(100 + ((i + 1) * 650) / turns);
  const holdAt = Math.min(arrives(turns - 1) + 250, 999);
  return {
    ...base,
    tracks: base.tracks.map((track, i) =>
      i < turns
        ? { ...track, atMs: arrives(i), durationMs: 250 }
        : { ...track, atMs: holdAt, durationMs: 1000 - holdAt },
    ),
  };
}

export function sceneAnimation(
  scene: SceneName,
  targetId: string,
  options: z.infer<typeof SceneOptionsSchema> = {},
  /** What a pinned scene moves (`sceneInnerSelector` inside the target). */
  pinTargetId = targetId,
): Pick<
  AnimationDefinition,
  'trigger' | 'tracks' | 'repeat' | 'alternate' | 'reducedMotion'
> {
  const step = (
    n: number,
    property: AnimationTrack['property'],
    from: string | number,
    to: string | number,
    extra: Partial<AnimationTrack> = {},
  ): AnimationTrack => ({
    id: `${targetId}-${scene}-${n}`.slice(0, 100),
    targetId,
    property,
    from,
    to,
    atMs: 0,
    delayMs: 0,
    durationMs: 1000,
    ease: 'linear',
    ...extra,
  });
  const played = {
    repeat: 0,
    alternate: false,
    reducedMotion: 'authored',
  } as const;
  switch (scene) {
    // The hero reacts to leaving: it is seen at once, so it never enters.
    case 'heroExit':
      return {
        ...played,
        trigger: {
          kind: 'scroll',
          targetId,
          start: { element: 0, viewport: 0 },
          end: { element: 1, viewport: 0 },
          clamp: true,
          smoothingMs: 400,
        },
        tracks: [
          step(0, 'y', '0px', `-${options.distance ?? '100px'}`),
          step(1, 'opacity', 1, 0.3),
        ],
      } as const;
    // On an image inside a frame that clips it: it settles from enlarged
    // while it crosses the screen, never smaller than the frame.
    case 'imageSettle':
      return {
        ...played,
        trigger: crossing(targetId, options.hero),
        tracks: [step(0, 'scale', 1.25, 1)],
      } as const;
    case 'parallax': {
      const distance = options.distance ?? '40px';
      return {
        ...played,
        trigger: crossing(targetId, options.hero),
        tracks: [step(0, 'y', `-${distance}`, distance)],
      } as const;
    }
    // A line wider than the screen slides sideways with the scroll; its
    // section clips it (overflow-x: clip).
    case 'kineticDrift':
      return {
        ...played,
        trigger: crossing(targetId, options.hero),
        tracks: [step(0, 'x', '0%', `-${options.distance ?? '25%'}`)],
      } as const;
    // A short statement whose words light up as the visitor reads down.
    case 'litWords':
      return {
        ...played,
        trigger: {
          kind: 'scroll',
          targetId,
          start: { element: 0, viewport: 0.8 },
          end: { element: 1, viewport: 0.4 },
          clamp: true,
          smoothingMs: 300,
        },
        tracks: [
          step(0, 'opacity', 0.2, 1, {
            split: 'words',
            splitClip: false,
            stagger: { mode: 'span', ms: 800, from: 'first' },
            durationMs: 200,
          }),
        ],
      } as const;
    // A shape or a framed photo turns and grows as it crosses the screen; it
    // rests upright at its CSS size halfway.
    case 'turnGrow': {
      const angle = options.angle ?? '12deg';
      return {
        ...played,
        trigger: crossing(targetId, options.hero),
        tracks: [
          step(0, 'rotate', `-${angle}`, angle),
          step(1, 'scale', 0.85, 1.1),
        ],
      } as const;
    }
    // A solid block over a photo or heading slides off it as it comes up the
    // screen. Its CSS parks it beside the content in a frame that clips it
    // (translateX 100%), so without motion the content shows.
    case 'wipe':
      return {
        ...played,
        trigger: {
          kind: 'scroll',
          targetId,
          start: { element: 0, viewport: 1 },
          end: { element: 0, viewport: 0.4 },
          clamp: true,
          smoothingMs: 300,
        },
        tracks: [step(0, 'x', '0%', options.distance ?? '101%')],
      } as const;
    // A row holding its content twice, moving left by one copy, forever.
    case 'ticker':
      return {
        ...played,
        repeat: -1,
        trigger: { kind: 'load' },
        tracks: [
          step(0, 'x', '0%', '-50%', {
            durationMs: options.durationMs ?? 40_000,
          }),
        ],
      } as const;
  }
  // The wrapper holds the screen from its top reaching the screen's top
  // until its bottom reaches the screen's bottom; its sticky child changes
  // meanwhile. Scroll-linked and tied to the scroll, with no smoothing.
  const pinned = {
    kind: 'scroll',
    targetId,
    start: { element: 0, viewport: 0 },
    end: { element: 1, viewport: 1 },
    clamp: true,
  } as const;
  switch (scene) {
    // A card grows to fill the screen.
    case 'pinnedGrow':
      return {
        ...played,
        trigger: pinned,
        tracks: [{ ...step(0, 'scale', 0.6, 1), targetId: pinTargetId }],
      } as const;
    // The content rises into place while the section holds.
    case 'pinnedReveal':
      return {
        ...played,
        trigger: pinned,
        tracks: [
          {
            ...step(0, 'y', options.distance ?? '25vh', '0px'),
            targetId: pinTargetId,
          },
          { ...step(1, 'opacity', 0, 1), targetId: pinTargetId },
        ],
      } as const;
    // Its steps come forward one after another while the section holds; at rest
    // all of them show. Colours for the steps are a separate animation
    // (stepColours): the steps keep the native scroll path.
    case 'pinnedSteps': {
      const stagger = { mode: 'span', ms: 650, from: 'first' } as const;
      return {
        ...played,
        trigger: pinned,
        tracks: [
          {
            ...step(0, 'opacity', 0.15, 1, { atMs: 100, durationMs: 250 }),
            targetId: pinTargetId,
            stagger,
          },
          {
            ...step(1, 'y', options.distance ?? '48px', '0px', {
              atMs: 100,
              durationMs: 250,
              ease: 'outCubic',
            }),
            targetId: pinTargetId,
            stagger,
          },
        ],
      } as const;
    }
    // The background turns from colour to colour, holding each a while.
    case 'pinnedColour': {
      const colors = options.colors;
      if (!colors) throw new Error('pinnedColour needs options.colors');
      const slot = 1000 / colors.length;
      const durationMs = Math.round(slot * 0.4);
      const turns = colors.slice(1).map((to, i) => ({
        ...step(i, 'backgroundColor', colors[i]!, to, {
          atMs: Math.round(slot * (i + 1) - durationMs / 2),
          durationMs,
        }),
        targetId: pinTargetId,
      }));
      // The timeline lasts as long as its last step: the last colour holds
      // to the end of the section's hold.
      const last = turns.at(-1)!;
      const holdAt = last.atMs + last.durationMs;
      const lastColour = colors.at(-1)!;
      return {
        ...played,
        trigger: pinned,
        tracks: [
          ...turns,
          {
            ...step(colors.length, 'backgroundColor', lastColour, lastColour, {
              atMs: holdAt,
              durationMs: 1000 - holdAt,
            }),
            targetId: pinTargetId,
          },
        ],
      } as const;
    }
    // A row wider than the screen (300vw by default) slides across it.
    case 'pinnedPan':
      return {
        ...played,
        trigger: pinned,
        tracks: [
          {
            ...step(0, 'x', '0%', `-${options.distance ?? '66.6667%'}`),
            targetId: pinTargetId,
          },
        ],
      } as const;
  }
}

/** One shared playhead per composition. The tracks remain regular editable
 * steps, including the holds at the beginning and end of the sequence. */
function compositionAnimation(
  { kind, count }: z.infer<typeof Composition>,
  targetId: string,
  child: (selector: string) => string,
): Pick<AnimationDefinition, 'trigger' | 'tracks'> {
  const tracks: AnimationTrack[] = [];
  const curve = 'cubic-bezier(0.45, 0, 0.25, 1)';
  function move(
    target: string,
    property: AnimationTrack['property'],
    from: number | string,
    to: number | string,
    atMs: number,
    durationMs: number,
  ) {
    tracks.push({
      id: `${kind}-${tracks.length + 1}`,
      targetId: target,
      property,
      from,
      to,
      atMs,
      durationMs,
      delayMs: 0,
      ease: curve,
    });
  }
  if (isOpeningReveal(kind)) {
    // The mask belongs to the visual alone. Wait for the visual when
    // mobile layouts put it below the headline and actions.
    if (kind === 'expandingFrame')
      move(targetId, '--ps-inset', '34%', '0%', 0, 1450);
    else move(targetId, '--ps-radius', '9%', '72%', 0, 1550);
    return {
      tracks,
      trigger: {
        kind: 'enter',
        targetId,
        start: { element: 0.1, viewport: 0.96 },
        repeat: false,
      },
    };
  }
  if (
    kind === 'shrinkingHero' ||
    kind === 'slidingWordmark' ||
    kind === 'maskedMedia'
  ) {
    if (kind === 'shrinkingHero') {
      move(targetId, 'scale', 1, 0.86, 0, 1000);
      move(targetId, '--ps-round', '0px', '36px', 0, 1000);
    } else if (kind === 'slidingWordmark') {
      // Scale leads the slide slightly. The lettering draws inward, then
      // glides into alignment without ever leaving its original line box.
      move(targetId, 'x', '0%', '-52%', 100, 900);
      move(targetId, 'scale', 1, 0.48, 0, 1000);
    } else {
      move(targetId, '--ps-feather', '72%', '18%', 0, 1000);
    }
    return { tracks, trigger: crossing(targetId, true) };
  }
  if (kind === 'expand') {
    // The frame opens faster than the photograph grows inside it.
    move(targetId, 'scale', 0.7, 1, 0, 1000);
    move(child('img'), 'scale', 1.24, 1, 0, 1000);
    return {
      tracks,
      trigger: { ...crossing(targetId), end: { element: 0, viewport: 0.08 } },
    };
  }
  const beats = Array.from({ length: count }, (_, i) =>
    child(`[data-ps-beat="${i + 1}"]`),
  );
  // One unit per subject. Most of it is still, with a transition
  // straddling each boundary. All subjects reverse on the same clock.
  const unit = 1000;
  for (const [i, beat] of beats.entries()) {
    const enter = i * unit,
      leave = enter + unit;
    if (kind === 'gallery') {
      for (let j = 1; j < count; j++)
        move(
          beat,
          'x',
          (i - j + 1) * 100 + '%',
          (i - j) * 100 + '%',
          j * unit - 300,
          600,
        );
    } else if (kind === 'spotlight') {
      if (i) move(beat, 'opacity', 0.55, 1, enter - 250, 500);
      if (i < count - 1) move(beat, 'opacity', 1, 0.55, leave - 250, 500);
    } else {
      // Word panels move through one shared baseline. Chapters instead
      // exchange a moving edge, leaving each page of artwork stationary.
      if (kind === 'wordSwap') {
        if (i) move(beat, '--ps-shift', '100%', '0%', enter - 300, 600);
        if (i < count - 1)
          move(beat, '--ps-shift', '0%', '-100%', leave - 300, 600);
      } else {
        if (i) move(beat, '--ps-right', '100%', '0%', enter - 300, 600);
        if (i < count - 1)
          move(beat, '--ps-left', '0%', '100%', leave - 300, 600);
      }
    }
  }
  // The timeline duration ends at the last keyframe. Give the last
  // subject the same reading time as the first, before releasing the pin.
  const last = beats[count - 1]!;
  const final = tracks[tracks.length - 1]!;
  move(last, final.property, final.to!, final.to!, count * unit - 100, 100);
  const trigger: AnimationDefinition['trigger'] =
    kind === 'spotlight'
      ? {
          ...crossing(targetId),
          start: { element: 0, viewport: 0.87 },
          end: { element: 1, viewport: 0.16 },
          smoothingMs: 480,
        }
      : {
          kind: 'scroll',
          targetId,
          start: { element: 0, viewport: 0 },
          end: { element: 1, viewport: 1 },
          clamp: true,
        };
  return { tracks, trigger };
}

const TrackEdit = z
  .object({
    durationMs: Time.optional(),
    delayMs: Time.optional(),
    atMs: Time.optional(),
    ease: Ease.optional(),
    from: Value.optional(),
    to: Value.optional(),
    stagger: Stagger.nullable().optional(),
  })
  .strict();
const NewTarget = z
  .object({
    /** The `data-ps-animation-id` of the element, or of the group container. */
    elementId: Id,
    selector: Target.shape.selector,
  })
  .strict();
const Change = z.union([
  z.object({ animationId: Id, trackId: Id, values: TrackEdit }).strict(),
  z.object({ animationId: Id, enabled: z.boolean() }).strict(),
  z
    .object({
      op: z.literal('setTrigger'),
      animationId: Id,
      trigger: Trigger,
      /** The element that starts it, added as a target when it has none. */
      triggerTarget: NewTarget.optional(),
    })
    .strict(),
  z
    .object({
      op: z.literal('applyPreset'),
      animationId: Id,
      preset: z.enum(presetNames),
      options: PresetOptionsSchema.optional(),
    })
    .strict(),
  z
    .object({
      op: z.literal('addAnimation'),
      animationId: Id,
      label: z.string().min(1).max(200),
      target: NewTarget,
      trigger: z.enum(['load', 'enter', 'scroll', 'hover', 'click']),
      preset: z.enum(presetNames),
      options: PresetOptionsSchema.optional(),
    })
    .strict(),
  z
    .object({
      op: z.literal('addComposition'),
      animationId: Id,
      label: z.string().min(1).max(200),
      target: z.object({ elementId: Id }).strict(),
      composition: Composition,
    })
    .strict(),
  // A signature scene on the element `target` names (sceneAnimation).
  z
    .object({
      op: z.literal('addScene'),
      animationId: Id,
      label: z.string().min(1).max(200),
      target: NewTarget,
      scene: z.enum(sceneNames),
      options: SceneOptionsSchema.optional(),
    })
    .strict(),
  z.object({ op: z.literal('removeAnimation'), animationId: Id }).strict(),
  // A step added to an animation, on the element `target` names. Timing it
  // leaves out follows the animation's first step.
  z
    .object({
      op: z.literal('addTrack'),
      animationId: Id,
      trackId: Id,
      target: NewTarget,
      track: z
        .object({
          property: TrackProperty,
          from: Value.optional(),
          to: Value.optional(),
          atMs: Time.optional(),
          delayMs: Time.optional(),
          durationMs: Time.optional(),
          ease: Ease.optional(),
          stagger: Stagger.optional(),
          split: z.enum(['words', 'chars', 'lines']).optional(),
          splitClip: z.boolean().optional(),
        })
        .strict(),
    })
    .strict(),
  z
    .object({ op: z.literal('removeTrack'), animationId: Id, trackId: Id })
    .strict(),
  // Null plays the animation at every window width.
  z
    .object({
      op: z.literal('setViewport'),
      animationId: Id,
      viewport: Viewport.nullable(),
    })
    .strict(),
  // Repeat (-1 forever), alternate and reduced-motion behaviour.
  z
    .object({
      op: z.literal('setPlayback'),
      animationId: Id,
      repeat: z.number().int().min(-1).max(100).optional(),
      alternate: z.boolean().optional(),
      reducedMotion: z.enum(['authored', 'finish']).optional(),
    })
    .strict(),
  // A new animation that plays a site pattern on `target`.
  z
    .object({
      op: z.literal('applyPattern'),
      animationId: Id,
      /** The name the motion panel shows; the pattern's own name when left out. */
      label: z.string().min(1).max(200).optional(),
      patternId: Id,
      target: NewTarget,
      delayMs: Time.optional(),
    })
    .strict(),
  // Customise: the pattern's current steps become the animation's own.
  z.object({ op: z.literal('detachPattern'), animationId: Id }).strict(),
  // The same element plays another site pattern.
  z
    .object({ op: z.literal('usePattern'), animationId: Id, patternId: Id })
    .strict(),
  // The extra delay of one pattern use, to sequence elements in a section.
  z
    .object({
      op: z.literal('setPatternDelay'),
      animationId: Id,
      delayMs: Time,
    })
    .strict(),
  z.object({ op: z.literal('setPageMotion'), motionOff: z.boolean() }).strict(),
]);
export type AnimationChange = z.infer<typeof Change>;
export const AnimationPatchSchema = z
  .object({
    baseRevision: z.number().int().min(0),
    changes: z.array(Change).min(1).max(100),
  })
  .strict();
export type AnimationPatch = z.infer<typeof AnimationPatchSchema>;

/** Inverse operations, applied in order. A restore puts the animation back
 *  at its old position, whether it was changed or removed. */
const UndoOperation = z.discriminatedUnion('op', [
  z
    .object({
      op: z.literal('restoreAnimation'),
      index: z.number().int().min(0),
      animation: AnimationSchema,
    })
    .strict(),
  z.object({ op: z.literal('deleteAnimation'), animationId: Id }).strict(),
  z.object({ op: z.literal('deleteTarget'), targetId: Id }).strict(),
  z
    .object({
      op: z.literal('restorePageMotion'),
      motionOff: z.boolean().nullable(),
    })
    .strict(),
]);
const AnimationUndoSchema = z
  .object({
    baseRevision: z.number().int().min(0),
    operations: z.array(UndoOperation).max(500),
  })
  .strict();
export type AnimationUndo = z.infer<typeof AnimationUndoSchema>;

/** Fields a preset decides. The rest (id, label, trigger, viewport, enabled,
 *  source) stay with the animation. */
function withPreset(
  animation: AnimationDefinition,
  targetId: string,
  preset: PresetName,
  options: z.infer<typeof PresetOptionsSchema> | undefined,
): AnimationDefinition {
  const {
    classChanges: _classes,
    displayChanges: _displays,
    ...rest
  } = animation;
  return {
    ...rest,
    tracks: presetTracks(preset, targetId, options),
    repeat: 0,
    alternate: false,
    reducedMotion: 'authored',
  };
}

/** The target an animation is about: what its trigger watches, else what it
 *  moves first. */
export function primaryTargetId(animation: AnimationDefinition) {
  if ('targetId' in animation.trigger) return animation.trigger.targetId;
  return (
    animation.tracks[0]?.targetId ??
    animation.classChanges?.[0]?.targetId ??
    animation.displayChanges?.[0]?.targetId
  );
}

/** What an animation moves, which can differ from what triggers it (a
 *  grouped entrance watches its container and moves the items). */
function animatedTargetId(animation: AnimationDefinition) {
  return (
    animation.tracks[0]?.targetId ??
    animation.classChanges?.[0]?.targetId ??
    animation.displayChanges?.[0]?.targetId ??
    ('targetId' in animation.trigger ? animation.trigger.targetId : undefined)
  );
}

export function applyAnimationPatch(
  input: unknown,
  patchInput: unknown,
  site?: SiteMotion | null,
) {
  const before = validateManifest(input, site),
    patch = AnimationPatchSchema.parse(patchInput);
  if (before.revision !== patch.baseRevision)
    throw new Error('Stale animation revision; reload before editing');
  const next = structuredClone(before);
  const originals = new Map<string, number>(),
    added = new Set<string>(),
    addedTargets: string[] = [];
  const remember = (id: string) => {
    if (originals.has(id) || added.has(id)) return;
    originals.set(
      id,
      before.animations.findIndex((item) => item.id === id),
    );
  };
  let pageMotion: boolean | null | undefined;
  /** `steps`: the change rewrites the animation's own steps or playback,
   *  which a pattern use does not have until it is customised. */
  const editable = (id: string, steps = false) => {
    const index = next.animations.findIndex((a) => a.id === id);
    const a = next.animations[index];
    if (!a) throw new Error(`Unknown animation: ${id}`);
    if (a.conversion !== 'converted' && !added.has(id))
      throw new Error(
        `Animation ${a.id} is not visually editable (${a.conversion})`,
      );
    if (steps && a.pattern)
      throw new Error(
        `Animation ${a.id} plays the ${a.pattern.id} pattern; customise it before changing its steps`,
      );
    remember(id);
    return index;
  };
  const isGroup = (targetId: string) =>
    !!next.targets.find((t) => t.id === targetId)?.selector;
  const patternFor = (id: string) => {
    const pattern = site?.patterns.find((p) => p.id === id);
    if (!pattern) throw new Error(`Unknown motion pattern: ${id}`);
    return pattern;
  };
  const touch = (a: AnimationDefinition) => {
    a.userModified = true;
    a.verification = 'unverified';
  };
  for (const change of patch.changes) {
    if (!('op' in change)) {
      const a =
        next.animations[editable(change.animationId, 'trackId' in change)]!;
      if ('trackId' in change) {
        const track = a.tracks.find((t) => t.id === change.trackId);
        if (!track) throw new Error(`Unknown track: ${change.trackId}`);
        const { stagger, ...values } = change.values;
        Object.assign(track, values);
        if (stagger === null) delete track.stagger;
        else if (stagger) track.stagger = stagger;
      } else a.enabled = change.enabled;
      touch(a);
      continue;
    }
    switch (change.op) {
      case 'setTrigger': {
        const a = next.animations[editable(change.animationId)]!;
        a.trigger =
          change.triggerTarget && 'targetId' in change.trigger
            ? {
                ...change.trigger,
                targetId: targetFor(next, change.triggerTarget, addedTargets)
                  .id,
              }
            : change.trigger;
        touch(a);
        break;
      }
      case 'applyPreset': {
        const index = editable(change.animationId, true);
        const a = next.animations[index]!;
        if (a.composition)
          throw new Error(
            'Replace the entire composition to switch to a preset',
          );
        const targetId = animatedTargetId(a);
        if (!targetId) throw new Error(`Animation ${a.id} has no target`);
        next.animations[index] = withPreset(
          a,
          targetId,
          change.preset,
          change.options,
        );
        touch(next.animations[index]!);
        break;
      }
      case 'addAnimation': {
        if (next.animations.some((a) => a.id === change.animationId))
          throw new Error(`Animation ${change.animationId} already exists`);
        const { elementId, selector } = change.target;
        const target = targetFor(next, change.target, addedTargets);
        // A grouped entrance is watched through its container.
        const triggerTarget =
          selector &&
          ['enter', 'scroll', 'hover', 'click'].includes(change.trigger)
            ? ensureContainerTarget(next, elementId, addedTargets)
            : target.id;
        const animation = withPreset(
          {
            id: change.animationId,
            label: change.label,
            enabled: true,
            conversion: 'converted',
            verification: 'unverified',
            source: {
              url: '',
              location: 'editor',
              adapter: 'pagesmith',
              fingerprint: '',
            },
            trigger: defaultTrigger(change.trigger, triggerTarget),
            repeat: 0,
            alternate: false,
            reducedMotion: 'authored',
            tracks: [],
            userModified: true,
          },
          target.id,
          change.preset,
          change.options,
        );
        next.animations.push(animation);
        added.add(animation.id);
        break;
      }
      case 'addComposition': {
        if (next.animations.some((a) => a.id === change.animationId))
          throw new Error(`Animation ${change.animationId} already exists`);
        const target = targetFor(next, change.target, addedTargets);
        const steps = compositionAnimation(
          change.composition,
          target.id,
          (selector) =>
            targetFor(next, { ...change.target, selector }, addedTargets).id,
        );
        next.animations.push({
          id: change.animationId,
          label: change.label,
          enabled: true,
          conversion: 'converted',
          verification: 'unverified',
          source: {
            url: '',
            location: 'editor',
            adapter: 'pagesmith',
            fingerprint: '',
          },
          composition: change.composition,
          ...steps,
          repeat: 0,
          alternate: false,
          reducedMotion: 'authored',
          userModified: true,
        });
        added.add(change.animationId);
        break;
      }
      case 'addScene': {
        if (next.animations.some((a) => a.id === change.animationId))
          throw new Error(`Animation ${change.animationId} already exists`);
        const target = targetFor(next, change.target, addedTargets);
        const pinned = isPinnedScene(change.scene);
        if (pinned && change.target.selector)
          throw new Error(
            `${change.scene} goes on the tall wrapper itself, not a group`,
          );
        const pin = pinned
          ? targetFor(
              next,
              {
                elementId: change.target.elementId,
                selector: sceneInnerSelector(change.scene),
              },
              addedTargets,
            )
          : target;
        // Steps with colours also turn the held screen behind them.
        const colours =
          change.scene === 'pinnedSteps' && change.options?.colors?.length
            ? change.options.colors
            : undefined;
        next.animations.push({
          id: change.animationId,
          label: change.label,
          enabled: true,
          conversion: 'converted',
          verification: 'unverified',
          source: {
            url: '',
            location: 'editor',
            adapter: 'pagesmith',
            fingerprint: '',
          },
          ...sceneAnimation(change.scene, target.id, change.options, pin.id),
          userModified: true,
        });
        added.add(change.animationId);
        if (colours) {
          const screen = targetFor(
            next,
            { elementId: change.target.elementId, selector: PIN_SELECTOR },
            addedTargets,
          );
          const colourId = `${change.animationId}-colours`;
          next.animations.push({
            id: colourId,
            label: `${change.label} colours`,
            enabled: true,
            conversion: 'converted',
            verification: 'unverified',
            source: {
              url: '',
              location: 'editor',
              adapter: 'pagesmith',
              fingerprint: '',
            },
            ...stepColourAnimation(target.id, screen.id, colours),
            userModified: true,
          });
          added.add(colourId);
        }
        break;
      }
      case 'addTrack': {
        const a = next.animations[editable(change.animationId, true)]!;
        if (a.tracks.some((t) => t.id === change.trackId))
          throw new Error(`Track ${change.trackId} already exists`);
        const timing = a.tracks[0] ?? {
          atMs: 0,
          delayMs: 0,
          durationMs: 600,
          ease: 'outCubic' as const,
        };
        a.tracks.push({
          id: change.trackId,
          targetId: targetFor(next, change.target, addedTargets).id,
          atMs: change.track.atMs ?? timing.atMs,
          delayMs: change.track.delayMs ?? timing.delayMs,
          durationMs: change.track.durationMs ?? timing.durationMs,
          ease: change.track.ease ?? timing.ease,
          property: change.track.property,
          ...(change.track.from !== undefined
            ? { from: change.track.from }
            : {}),
          ...(change.track.to !== undefined ? { to: change.track.to } : {}),
          ...(change.track.stagger ? { stagger: change.track.stagger } : {}),
          ...(change.track.split ? { split: change.track.split } : {}),
          ...(change.track.splitClip !== undefined
            ? { splitClip: change.track.splitClip }
            : {}),
        });
        touch(a);
        break;
      }
      case 'removeTrack': {
        const a = next.animations[editable(change.animationId, true)]!;
        const index = a.tracks.findIndex((t) => t.id === change.trackId);
        if (index < 0) throw new Error(`Unknown track: ${change.trackId}`);
        a.tracks.splice(index, 1);
        touch(a);
        break;
      }
      case 'setViewport': {
        const a = next.animations[editable(change.animationId)]!;
        if (change.viewport) a.viewport = change.viewport;
        else delete a.viewport;
        touch(a);
        break;
      }
      case 'setPlayback': {
        const a = next.animations[editable(change.animationId, true)]!;
        if (change.repeat !== undefined) a.repeat = change.repeat;
        if (change.alternate !== undefined) a.alternate = change.alternate;
        if (change.reducedMotion) a.reducedMotion = change.reducedMotion;
        touch(a);
        break;
      }
      case 'applyPattern': {
        if (next.animations.some((a) => a.id === change.animationId))
          throw new Error(`Animation ${change.animationId} already exists`);
        const pattern = patternFor(change.patternId);
        const target = targetFor(next, change.target, addedTargets);
        // A group's entrance is watched through its container.
        const triggerTargetId =
          change.target.selector && pattern.trigger !== 'load'
            ? ensureContainerTarget(next, change.target.elementId, addedTargets)
            : undefined;
        next.animations.push({
          id: change.animationId,
          label: change.label ?? pattern.label,
          enabled: true,
          conversion: 'converted',
          verification: 'unverified',
          source: {
            url: '',
            location: 'editor',
            adapter: 'pagesmith',
            fingerprint: '',
          },
          trigger: defaultTrigger(
            pattern.trigger,
            triggerTargetId ?? target.id,
          ),
          repeat: 0,
          alternate: false,
          reducedMotion: 'authored',
          tracks: [],
          userModified: true,
          pattern: {
            id: pattern.id,
            targetId: target.id,
            ...(triggerTargetId ? { triggerTargetId } : {}),
            ...(change.delayMs ? { delayMs: change.delayMs } : {}),
          },
        });
        added.add(change.animationId);
        break;
      }
      case 'detachPattern': {
        const index = editable(change.animationId);
        const a = next.animations[index]!;
        if (!a.pattern)
          throw new Error(`Animation ${a.id} does not play a pattern`);
        patternFor(a.pattern.id);
        const { pattern: _pattern, ...own } = expandAnimation(a, site, isGroup);
        next.animations[index] = own;
        touch(next.animations[index]!);
        break;
      }
      case 'usePattern': {
        const a = next.animations[editable(change.animationId)]!;
        if (!a.pattern)
          throw new Error(`Animation ${a.id} does not play a pattern`);
        const pattern = patternFor(change.patternId);
        a.pattern = { ...a.pattern, id: pattern.id };
        a.label = pattern.label;
        if (a.trigger.kind !== pattern.trigger)
          a.trigger = defaultTrigger(
            pattern.trigger,
            a.pattern.triggerTargetId ?? a.pattern.targetId,
          );
        touch(a);
        break;
      }
      case 'setPatternDelay': {
        const a = next.animations[editable(change.animationId)]!;
        if (!a.pattern)
          throw new Error(`Animation ${a.id} does not play a pattern`);
        if (change.delayMs) a.pattern.delayMs = change.delayMs;
        else delete a.pattern.delayMs;
        touch(a);
        break;
      }
      case 'setPageMotion': {
        if (pageMotion === undefined) pageMotion = before.motionOff ?? null;
        if (change.motionOff) next.motionOff = true;
        else delete next.motionOff;
        break;
      }
      case 'removeAnimation': {
        const index = editable(change.animationId);
        next.animations.splice(index, 1);
        added.delete(change.animationId);
        break;
      }
    }
  }
  next.revision++;
  const operations: AnimationUndo['operations'] = [
    ...[...added].map((animationId) => ({
      op: 'deleteAnimation' as const,
      animationId,
    })),
    ...addedTargets.map((targetId) => ({
      op: 'deleteTarget' as const,
      targetId,
    })),
    ...[...originals.values()]
      .sort((a, b) => a - b)
      .map((index) => ({
        op: 'restoreAnimation' as const,
        index,
        animation: structuredClone(before.animations[index]!),
      })),
    ...(pageMotion !== undefined
      ? [{ op: 'restorePageMotion' as const, motionOff: pageMotion }]
      : []),
  ];
  return {
    manifest: validateManifest(next, site),
    undo: { baseRevision: next.revision, operations } satisfies AnimationUndo,
  };
}

/** The target for an element (or a group of items inside it), added when
 *  the manifest has none yet. */
function targetFor(
  manifest: AnimationManifest,
  { elementId, selector }: z.infer<typeof NewTarget>,
  addedTargets: string[],
) {
  const existing = manifest.targets.find(
    (t) =>
      t.elementIds.length === 1 &&
      t.elementIds[0] === elementId &&
      t.selector === selector,
  );
  if (existing) return existing;
  const target: AnimationTarget = {
    id: `${elementId}${selector ? '-group' : ''}`,
    elementIds: [elementId],
    sourceSelector: `[data-ps-animation-id="${elementId}"]${selector ? ` ${selector}` : ''}`,
    ...(selector ? { selector } : {}),
  };
  if (manifest.targets.some((t) => t.id === target.id))
    target.id = `${target.id}-${manifest.targets.length}`.slice(0, 100);
  manifest.targets.push(target);
  addedTargets.push(target.id);
  return target;
}

function ensureContainerTarget(
  manifest: AnimationManifest,
  elementId: string,
  addedTargets: string[],
) {
  const existing = manifest.targets.find(
    (t) =>
      !t.selector && t.elementIds.length === 1 && t.elementIds[0] === elementId,
  );
  if (existing) return existing.id;
  const id = manifest.targets.some((t) => t.id === elementId)
    ? `${elementId}-container`.slice(0, 100)
    : elementId;
  manifest.targets.push({
    id,
    elementIds: [elementId],
    sourceSelector: `[data-ps-animation-id="${elementId}"]`,
  });
  addedTargets.push(id);
  return id;
}

/** Older receipts listed the changed animations; they restore in place. */
const LegacyUndo = z
  .object({
    baseRevision: z.number().int().min(0),
    animations: z.array(AnimationSchema),
  })
  .strict();

export function undoAnimationPatch(
  input: unknown,
  undoInput: unknown,
  site?: SiteMotion | null,
) {
  const manifest = validateManifest(input, site);
  const legacy = LegacyUndo.safeParse(undoInput);
  const undo: AnimationUndo = legacy.success
    ? {
        baseRevision: legacy.data.baseRevision,
        operations: legacy.data.animations.map((animation) => {
          const index = manifest.animations.findIndex(
            (a) => a.id === animation.id,
          );
          if (index < 0) throw new Error('Undo target was deleted');
          return { op: 'restoreAnimation' as const, index, animation };
        }),
      }
    : AnimationUndoSchema.parse(undoInput);
  if (manifest.revision !== undo.baseRevision)
    throw new Error('Stale animation undo');
  const next = structuredClone(manifest);
  for (const operation of undo.operations) {
    if (operation.op === 'deleteAnimation')
      next.animations = next.animations.filter(
        (a) => a.id !== operation.animationId,
      );
    else if (operation.op === 'deleteTarget')
      next.targets = next.targets.filter((t) => t.id !== operation.targetId);
    else if (operation.op === 'restorePageMotion') {
      if (operation.motionOff) next.motionOff = true;
      else delete next.motionOff;
    } else {
      const current = next.animations.findIndex(
        (a) => a.id === operation.animation.id,
      );
      if (current >= 0) next.animations[current] = operation.animation;
      else
        next.animations.splice(
          Math.min(operation.index, next.animations.length),
          0,
          operation.animation,
        );
    }
  }
  return validateManifest({ ...next, revision: manifest.revision + 1 }, site);
}

/** Reimport is intentionally atomic. Caller must resolve changed/deleted user-edited definitions. */
export function reconcileAnimationImport(existing: unknown, incoming: unknown) {
  const old = validateManifest(existing),
    next = validateManifest(incoming);
  const conflicts = old.animations
    .filter((a) => a.userModified)
    .map((a) => a.id);
  if (conflicts.length) return { manifest: old, conflicts };
  return {
    manifest: validateManifest({ ...next, revision: old.revision + 1 }),
    conflicts,
  };
}

/**
 * Copies every target and animation bound to the remapped elements, so a
 * duplicated section animates like the original instead of matching it twice.
 * An animation that also touches elements outside the copy keeps those.
 */
export function cloneAnimationsForElements(
  input: unknown,
  elementIds: ReadonlyMap<string, string>,
  suffix: string,
  site?: SiteMotion | null,
) {
  const manifest = validateManifest(input, site);
  const targetIds = new Map<string, string>();
  const targets = manifest.targets.flatMap((target) => {
    if (!target.elementIds.some((id) => elementIds.has(id))) return [];
    const id = `${target.id.slice(0, 99 - suffix.length)}-${suffix}`;
    targetIds.set(target.id, id);
    return [
      {
        ...target,
        id,
        elementIds: target.elementIds.map((e) => elementIds.get(e) ?? e),
      },
    ];
  });
  const mapTarget = (id: string) => targetIds.get(id) ?? id;
  const animations = manifest.animations.flatMap((animation) => {
    const touched =
      [
        ...animation.tracks,
        ...(animation.classChanges ?? []),
        ...(animation.displayChanges ?? []),
      ].some((item) => targetIds.has(item.targetId)) ||
      (!!animation.pattern && targetIds.has(animation.pattern.targetId));
    if (!touched) return [];
    return [
      {
        ...structuredClone(animation),
        id: `${animation.id.slice(0, 99 - suffix.length)}-${suffix}`,
        trigger:
          'targetId' in animation.trigger
            ? {
                ...animation.trigger,
                targetId: mapTarget(animation.trigger.targetId),
              }
            : animation.trigger,
        tracks: animation.tracks.map((t) => ({
          ...t,
          targetId: mapTarget(t.targetId),
        })),
        ...(animation.classChanges && {
          classChanges: animation.classChanges.map((c) => ({
            ...c,
            targetId: mapTarget(c.targetId),
          })),
        }),
        ...(animation.displayChanges && {
          displayChanges: animation.displayChanges.map((c) => ({
            ...c,
            targetId: mapTarget(c.targetId),
          })),
        }),
        ...(animation.pattern && {
          pattern: {
            ...animation.pattern,
            targetId: mapTarget(animation.pattern.targetId),
            ...(animation.pattern.triggerTargetId && {
              triggerTargetId: mapTarget(animation.pattern.triggerTargetId),
            }),
          },
        }),
      },
    ];
  });
  if (!animations.length && !targets.length) return null;
  return validateManifest(
    {
      ...manifest,
      revision: manifest.revision + 1,
      targets: [...manifest.targets, ...targets],
      animations: [...manifest.animations, ...animations],
    },
    site,
  );
}
