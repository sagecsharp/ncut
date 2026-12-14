# ncut architecture

ncut is an in-browser video editor: multi-track timeline, real-time canvas preview, keyframes, a 3d space (unlit unless a clip is lit)
with cameras, gpu effects and transitions, animated text, local-only storage (indexeddb),
export through webcodecs up to 240 fps. no server, no accounts, no watermark.

stack: vite 8, react 19, typescript 7 (strict), zustand 5, mediabunny (muxing/encoding/decoding),
lucide-react (icons). plain css with tokens. package manager is npm.

## layout of src/

```
types.ts                 data model. read this first.
lib/time.ts              clamp, snapToFrame, formatTimecode, formatDuration, formatBytes, formatTimeAs, formatAmount, rulerLabelFor, parseTimeEntry
lib/timelineOps.ts       pure helpers: clipEnd, projectDuration, getTrackClips, isRangeFree, findFreeStart,
                         findTrackWithRoom, clipsAtTime, sourceTimeAt, fadeFactor, collectSnapPoints, snapTime
lib/factory.ts           createProject, createClipFromAsset, createTextClip, CANVAS_PRESETS, FPS_OPTIONS, FONT_FAMILIES
lib/dnd.ts               drag payloads between media panel and timeline/preview
lib/anim.ts              keyframes: animProps, valueAt, resolveClip (bakes keys into a clip for one time), easings. evalKeys has one
                         'bezier' branch (the custom ease) clamped by keyRange; every older ease gives the same doubles
lib/keyBezier.ts         the custom ease ('bezier'): a handle is { speed, influence }, the cubic part with a newton then bisection solve in
                         plain arithmetic (page, exporter and workers agree to the bit), the cubic twin of every named ease, split at a
                         time, collapse back to a name, join, mirror. imports types only. pure
lib/inOut.ts             the timeline in / out range, [in, out): the one reader of it (cleanRange, frameAt / markOutTime / lastFrameStart,
                         the spans, editableTrackIds). a bad value reads as no range. pure
lib/trackTools.ts        track height (28 to 240 px, the ladder), sync lock and track order. the one sync rule: syncTrackIds = unlocked and
                         (edited or sync lock on). keepHeights (undo keeps the rows of now), timelineOnlyChange. pure
lib/marks.ts             the marks of one media file (MediaAsset.marks, the source view): markMediaIn / markMediaOut, frame steps and
                         labels. the frame rules come from lib/inOut.ts. pure
lib/matchFrame.ts        match frame: matchFrameAt (the clip under the playhead and the moment of its media), planReverseMatch (back)
lib/soundPair.ts         separate sound: a pair is a video clip and an audio clip of one file in one group (group + file + kind), found on
                         the fly (pairIndex, cached per clips array). nothing is saved. pure
lib/mix.ts               the one folded mix rule: a track fader times each clip's gain, the output level times everything, pan is a left /
                         right gain pair, no buses. the preview and the export both call it. neutral = no node, the same export calls.
                         clipMix takes a ClipSound (audioCross.ts); null keeps every old expression. pure
lib/audioCross.ts        audio crossfades and fade shapes (power, linear, smooth). the crossfade is stored on the clip after the edit (what
                         was asked); what plays is worked out per read (crossfadeSpan: held to the media there is, half the clip it reaches
                         into and 10 s) and never written back. soundIndex gives entries only for clips in a playing crossfade or with a
                         shaped fade, else the one shared EMPTY_SOUNDS, so every other clip keeps its exact numbers. soundGainAt is the
                         one gain rule: clipMix (preview) and soundGainPoints (export) both call it. never imports lib/mix.ts. pure
lib/gradeData.ts         the color grade's data: wheel and curve keys, normalizeGrade, isGradeActive, hasGrade. pure
lib/cube.ts              .cube luts: parseCube (one parser on every thread, 1d and 3d tables, domains, a line number on every refusal) and
                         writeCube. pure
lib/loudness.ts          bs.1770 k weighting at any rate, gates, momentary / short term / integrated, range, true peak, the trace the
                         gain plan counts blocks on. Float32Array buffers. pure
lib/limiter.ts           the true peak lookahead limiter and the output stage (gain, a limiter only past the ceiling). pure
lib/gradeMath.ts         the grade's maths: rec 709 luma and hue, wheel puck positions, the curve sampler. pure
lib/tempo.ts             the tempo of a clip's sound (bpm + where a beat falls) as a beat grid on the timeline that
                         follows the clip's start, trim and speed. tap tempo. which sound an effect clip follows (EffectClip.beat),
                         cycle lines, the pulse envelope. pure
lib/transitions.ts       where a clip's transition sits in time (transitionSpan, transitionsAt, transitionHolds)
lib/links.ts             ids that point at other clips: parent (attach), look target, camera target, the clip an effect
                         sits on, the matte clip of a matted clip, groups. cycle checks, relinking copies and split halves
lib/subtitles.ts         .srt / .vtt parsing and writing, splitting a text into caption sized cues
lib/templates.ts         starter timelines for the new project dialog
lib/gif.ts               dependency-free gif encoder (palette, dithering, lzw)
lib/fonts.ts             font catalog: bundled (lazy css imports), system, local and imported fonts
lib/fontDetect.ts        does a family really render here (measured, not asked): the export warns when not
lib/perf.ts              frame-time monitor behind the fps counter
lib/appearance.ts        theme mode (auto/black/white) + tint, saved in localStorage, applied to <html>
lib/updateNotice.ts      the toast when an update of the desktop app is ready (once per version), and when a check the
                         user asked for failed
lib/wallpaper.ts         the ui wallpaper: the picture in its own indexeddb (ncut-wallpaper), the settings in localStorage,
                         one fixed layer behind the app, data-wallpaper="on" on <html> while a picture shows
store/editorStore.ts     useEditor: project, selection, undo/redo, clipboard, zoom, snapping + every edit action
store/playback.ts        usePlayback: the master clock (time, playing, loop, volume, speed, rate + shuttle). clock bounds: shift+space
                         plays in to out and stops on the last frame inside, loop with a range loops inside it (clockBounds,
                         advanceClock's start bound). no range = the whole project, as before
store/source.ts          useSource: the source view's clock with its own raf. one plays at a time: timeline play pauses it, a hidden pane
                         or the export stops it. never in useUi, so a playing source never redraws the output
store/solo.ts            useSolo: the tracks on solo, listening only. not saved, not undone, not exported, cleared when another project opens
store/timeDisplay.ts     useTimeDisplay: timecode | frames | seconds, per machine (localStorage). drives the transport and the ruler;
                         other readouts stay timecode
store/mcpCursors.ts      useMcpCursors: the cursors of mcp clients (one per name, at most 8), no dom
store/ui.ts              useUi: open dialog, toasts, preview mode output | scene | source (previewMode = the active view, it takes the
                         keys; programMode = the timeline side, output | scene; the engine only checks 'scene', so it draws the output
                         unchanged), trimMode / trimEdge (trim mode and the picked edge), mediaTab (the media panel's tab), keySel /
                         keyFocus (the selected keyframes of the keyframe panel and whether it has the focus), crossfadePick (the picked
                         crossfade, valid only while the selection is the array it was made with), exportAsk (a request to open the
                         export dialog with an advanced part or a preset). none of it is saved
store/session.ts         open/create/close/duplicate/delete projects, url hash routing, autosave
storage/db.ts            indexeddb: projects + media blobs
storage/projectFile.ts   one .ncut file = project + media + imported font files of its text clips
storage/posters.ts       small pictures of the preview for the project cards (localStorage)
media/registry.ts        runtime assetId -> blob + object url
media/importer.ts        importFiles, deleteAsset, detectKind            (media feature)
media/lutTables.ts       the .cube tables per thread: one parse, a shared promise, putLut / requestLut / loadLutTables. no registry import
media/lutStrip.ts        the picture on a lut card (a hue sweep over a gray ramp through the lut). pure
media/derived.ts         getThumbnail, getFilmstrip, getWaveform         (media feature)
media/seekFrame.ts       seek a video element and wait for the picture (not only 'seeked') before drawing it
media/stripPlan.ts       which frame stands for a slot of a filmstrip: the key frame inside it when there is one
media/shrink.ts          a decoded frame as a small picture, shrunk by the gpu (same pixels as the 2d canvas way)
media/dataUrl.ts         a small canvas as a jpeg right now (toBlob waits for an idle moment of the page)
engine/draw.ts           renderFrame(ctx, project, time, resolver, opts) + renderSceneView, getClipBox, hitTestBox
engine/text.ts           text layout and drawing (styles, wrap, curve, per-glyph animation states)
engine/textAnim.ts       the per-letter text animations (in / out / loop)
engine/counter.ts        running numbers in text clips (counterValue, counterText, resolveCounter)
engine/shape.ts          shape clips (rect, ellipse, polygon, star ...), shapeOutline (the outline as one path)
engine/shapeTrim.ts      draw on: flatten an outline and cut it to a share of its length (drawStart / drawEnd)
engine/textDepth.ts      block text in 3d: how many side layers a text gets, where they sit, how they are shaded
engine/clipAnim.ts       ready-made motions for whole clips (in / out / loop), some only for 3d clips
engine/parent.ts         attached clips: world pose of a clip under its parents (2d, 3d, camera parents)
engine/pivot.ts          a clip's pivot: the nine spots, the pivot offset of a box, pictureBox (pure)
engine/clipLook.ts       per-clip color correction + green screen (one small webgl2 program per channel). a second look program
                         for the grade is built lazily on the first graded clip, and a third one on the first live lut; the plain and
                         the grade program stay byte identical
engine/grade.ts          the color grade: the glsl chunk (GRADE_GLSL), gradeData (wheels to uniforms, the curve table) and its js mirror
engine/gradeLut.ts       the lut in the grade: LutBind (lutBindOf: null unless the table is loaded, not identity and mix over 0),
                         GRADE_LUT_GLSL (a lut at l1 or l2, tetrahedral), lutColor, its js mirror
engine/lutGl.ts          the lut textures on one gl context: RGB32F tables on units 2 and 3 (setLutUnits after link), lru of 4
engine/lutScope.ts       the render scope: withLuts(lookup, fn) gives the tables to a render, lutNow(media) reads them. no lut outside one
engine/matte.ts          track mattes: matteTable (null when no matte counts, one cached lookup), matteSourceSet, the four modes. pure
engine/mask.ts           clip masks (box, oval, half, strip, star, heart) with a soft edge
engine/clipFx.ts         which effect clips sit on which clip (EffectClip.target), cached per clips array
engine/blurStyle.ts      sample times and weights of the per-clip motion blur kinds (even, trail, ghost)
engine/effects/          effect registry + defs (glsl, one file per pack) + the webgl2 runner for adjustment layers
engine/transitions/      transition registry + defs (glsl) + the webgl2 runner
engine/scene3d/          3d math, camera rig, model matrices, the webgl2 scene renderer (unlit, or lit by light.ts), the skybox (sky.ts, skyLight.ts, skyFit.ts), depth of field (focus.ts),
                         meshes.ts (plane, box, ball ... and solids pushed out of a 2d outline: outline2d.ts)
components/ui/           Dialog, SliderField (the one number control: drag, type, double click) + sliderMath.ts (its pure rules), tips (the one tooltip layer), Toasts, FpsCounter, AppearanceSettings
features/editor/         EditorLayout (header, media | preview | properties, timeline) with splitters
features/projects/       ProjectsScreen
features/mcp/            McpCursors (the fixed layer that draws the cursors) + locate.ts (a target -> a point on the screen)
features/shell/          Header, ProjectSettingsDialog, ShortcutsDialog, useShortcuts, the command palette (ctrl+k), tip() and reasons (why an action does nothing now)
features/media/          MediaPanel (media, text, shapes, effects, transitions, layers tabs), the mixer tab (MixerPanel.tsx + mixer/), captions tools,
                         favorites.ts (starred effects / transitions, kept in localStorage), transitionBatch.ts
                         (a transition on every cut of a track, shuffle, same length) + transitionApply.ts
                         (a transition never longer than its cut allows, the last used one). mixer/LoudnessStrip.tsx (the live loudness
                         beside the output strip) with loudnessTap.ts (holdLoudness: a second output of the output level node, held only
                         while the strip is open and on screen) and loudnessLoop.ts, mixer/MeasureBar.tsx (measure mix and the target).
                         lut cards (a lut is media, not a clip)
features/fonts/          FontPicker
features/timeline/       Timeline. trimModes.ts (pure plans: ripple trim, move the edit, slip, slide, stretch), syncShift.ts (which
                         tracks a ripple moves), trimPress.ts (what a press means in trim mode), trimDrag.ts (drag delta, snap,
                         readout) and the 'edit' gesture kind in gestures.ts. trimActions.ts runs the trim keys, trimLive.ts feeds the
                         two frame view (preview/TrimView.tsx), trimCursors.ts has the pointer shapes.
                         rangeEdit.ts (pure lift and extract plans; rangeActions.ts runRangeEdit applies one as one undo step).
                         editPlan.ts plans three point edits, editActions.ts applies one as one undo step in stages. targets live in useEditTargets, out of useUi.
                         (editTargets.ts. the preview engine redraws on every useUi change, a target must not cost one.)
                         timeNudge.ts (pure nudge plans, the edits for up / down), nudgeActions.ts, rulerLabel.ts (the ruler's labels
                         in the chosen time display).
                         effectFollow.ts / followMoves.ts / followApply.ts: effects put on a clip follow it
                         through every way a clip can move (drag, trim, inspector fields, gaps, speed, freeze frame).
                         beats.ts + beatActions.ts (markers on the beats of a clip's sound, from its waveform peaks,
                         or from its tempo when one is set). tempoActions.ts (detect the bpm of a clip, which clips can
                         lend their beat to the keyframes of another). ClipCanvas draws the beat ticks.
                         sequence.ts + sequenceActions.ts (clips in a row, fitted to the markers, cut at the markers)
                         track tools: TrackHeader.tsx (two rows from 48 px, one below) with headToggles.ts, headDrag.ts (drag the bottom
                         edge for the height, press and drag to reorder), trackOrder.ts (pure: where a dragged track lands) and
                         trackDrop.ts (the drop line), trackActions.ts (heights, order, sync lock), clipStrip.ts (pure: what a clip
                         draws at a height). syncShift.ts has pairDrift: the clips that go out of sync with their mate in an edit.
                         crossfades: crossfadePlan.ts (pure planners), crossfadeActions.ts (the pick, the menu, one undo step each),
                         CrossfadeLayer.tsx in TrackLane.tsx (a box per crossfade in the lane, no change in ClipView.tsx).
                         the keyframe panel: KeyPanel.tsx under `.timeline-body`, mounted only while open. keyPanelState.ts (its prefs,
                         in localStorage), keySelection.ts (KeyRef { clipId, prop, t }, t in clip local seconds), keyPlan.ts (pure: move,
                         stretch, nudge, delete, paste, ease as plans), keyLaneActions.ts (applyKeyPlan, followKeySel), KeyLanes.tsx
                         (one canvas) with keyLanesModel.ts and keyDrag.ts, KeyMenu.tsx. the graph view of it: GraphEditor.tsx,
                         GraphPlot.tsx, GraphBar.tsx, GraphList.tsx, graphDraw.ts, graphModel.ts and graphPlan.ts (pure), graphState.ts
                         (prefs and the view), graphActions.ts
features/preview/        Preview. SceneOverlay (the scene view tools), sceneGizmo.ts (handles, axis lock),
                         sceneControls.ts (blender or unity controls: what a press, a key and a numpad key mean,
                         typed numbers, the selection box; the choice is kept in localStorage),
                         sceneHelpers.ts (focus plane, floor grid, readouts). scrubFeed.ts + scrubPlan.ts: decoded
                         frames for the paused preview while the playhead is dragged forward through a video.
                         SourceView.tsx + sourcePlayer.ts (the source view: one media file with its own player and playhead,
                         clocked by store/source.ts; SourceScrub, SourceTransport, SourceEdits, sourceKeys.ts). TrimView.tsx (the two
                         frame view of a trim). meterTaps.ts (the bridge: meters hold taps by key, a track id or 'output', the preview
                         engine builds them; no react, no dom; a tap exists only while held).
                         timeEntry.ts, timeEntryPlan.ts (pure), timeEntryApply.ts, TimeField.tsx (type a time to go there,
                         or an amount to move by: the plan steps the playhead, moves clips or trims the selected edge).
                         scopes: scopeTap.ts, scopesState.ts, scopes.ts, scopeRead.ts, scopeRunner.ts, scopePlot.ts, scopesLayout.ts,
                         probe.ts, ScopesStrip.tsx, PixelProbe.tsx
                         soundSync.ts (the sound twins of a crossfade: a video clip that sounds before its start or after its end gets an
                         audio element on the same file, pool key twinKey `<id>~sound`, while its video element plays at gain 0. a twin that
                         failed leaves the video sounding. mixDebug.twins counts them). meterTaps.ts also has audioOut(), the output level
                         node the loudness strip taps. timelineOnlyChange skips a change of only heights or sync lock
features/properties/     PropertiesPanel. fieldFeel.ts (the usual range, hard range, step, snap and rest of every number in the
                         panel; a test pins it to lib/anim.ts), multiEdit.ts + MultiField.tsx (one field for many clips),
                         pivotPlan.ts + attachPlan.ts (pivot and attach keep the clip in place), bendGroup.ts + bendActions.ts
                         (several clips bent as one). arrange3d.ts (layouts), place3d.ts + placeActions.ts (in front of the camera,
                         frame with the camera, floor), FocusSection (depth of field), splitLayout.ts + splitActions.ts
                         (split screen: the canvas cut into cells, every selected clip fitted into one),
                         repeat.ts + repeatActions.ts (a row of copies, each a step further), keyTools.ts +
                         keyActions.ts + keyClipboard.ts (reverse / fit / repeat / wiggle / copy a whole animation),
                         beatKeys.ts + BeatSections.tsx (the tempo section, and keyframes on the beat: snap, fit,
                         loop, ping pong. the loop is baked into ordinary keys, the engine knows nothing about it),
                         textSplit.ts + textSplitActions.ts (a text into one clip per letter, word or line),
                         cascade.ts + cascadeActions.ts (a selection staggered in time, fly in / out keys),
                         pathMoves.ts + pathActions.ts (motion paths written as position keys),
                         GradeSection (color wheels and curves), gradePlan.ts + gradeActions.ts (the grade edits as plans, one undo step each),
                         GradeLut.tsx (the lut row of the grade), lutPlan.ts (pure plans), lutSave.ts (save the grade as a .cube),
                         lutActions.ts. MatteSection.tsx + matteActions.ts (the matte of a clip). CrossfadeSection.tsx + FadeShapeRow.tsx
features/export/         ExportDialog + the offline renderer (exporter.ts) and what makes it fast: parallel.ts,
                         segment.ts, exportWorker.ts, sources.ts, mediaCheck.ts (parts in workers), encoderSetup.ts
                         (the gpu encoder above full hd), sink.ts (big files on disk), gifPlan.ts / gifPool.ts /
                         gifWorker.ts (gif on workers). the delivery controls: delivery.ts (the choices and their defaults),
                         deliveryProbe.ts, deliveryArgs.ts, alphaNotes.ts, frameFit.ts, AdvancedExport.tsx, useDeliveryStatus.ts.
                         loudness: audioPump.ts, outputPlan.ts, measureMix.ts, soundSignature.ts, loudnessPrefs.ts. see "export" below
styles/theme.css         design tokens
styles/base.css          shared classes (.btn, .icon-btn, .input, .select, .range, .panel, .tabs, .menu, .dialog ...)
```

## data model in one paragraph

a `Project` has `assets` (metadata of imported files), `tracks` and a flat `clips` list (each clip has a `trackId`).
`tracks[0]` is the top row and the top visual layer. video tracks (video, image, text clips) always come before
audio tracks (audio clips). all times are seconds. clips on one track never overlap. a clip covers
`[start, start + duration)`. for video/audio clips, source time = `trimStart + (t - start) * speed`.
`transform.x/y` are offsets from the canvas center in canvas pixels, `scale: 1` = contain-fit for media and
natural size for text. `fadeIn/fadeOut` scale opacity (visual) and gain (audio).

more clip types live on video tracks: `shape` (a drawn figure, visual like an image), `effect` (an adjustment
layer: changes the picture made by everything below its track) and `camera` (the 3d camera for its time range).

the professional editing fields are all optional and a missing one is today's behavior, so old projects open, draw,
sound and export as before:
- `Clip.crossfade` (video and audio clips): the sound of the clip before fades into this one across the edit where it starts, `before`
  and `after` seconds, a `shape`. what is stored is what was asked, what plays is worked out per read.
- `fadeInShape` / `fadeOutShape` (video and audio clips): the shape of the sound fades, power or smooth. missing = linear.
- `Keyframe.in` / `Keyframe.out`: a handle `{ speed, influence }` on a key whose part has the ease 'bezier' (shown as "custom").
- `Track.height` (css px, 28 to 240) and `Track.syncLock` (only `false` is stored): missing = the 56 / 48 px rows and sync lock on.
- `MediaKind` 'lut' (a .cube file read at import, `MediaAsset.lut`) and `ClipGrade.lut` (the media, mix, first or last, made for): a lut
  is media, never a clip.
- `Spatial.matte` (`{ clip, mode }` on a picture clip): the clip that cuts this one, in one of four modes.

## the frame renderer

`engine/draw.ts` `renderFrame` draws one frame of a project at a time onto a 2d canvas. the live preview
and the exporter both call it with their own source resolver, so they always match. the rule that keeps
them matching: a frame depends only on `(project, time)`. never on the wall clock, never on random
numbers at draw time (effects get a per-clip `seed`).

- layers are painted bottom track first. a run of consecutive 3d clips is rendered together through the
  camera by `engine/scene3d/renderer.ts` (depth tested; unlit unless a clip has `lit`) and laid over the canvas.
- keyframes: `resolveClip(clip, time)` returns the clip with every animated property baked in. always
  edit animatable numbers through the store's `setClipValue` (it writes a key when the property is animated).
- effects: an effect clip post-processes the canvas below it in webgl2 (`engine/effects/runner.ts`).
  an effect with `temporal` (motion blur, echo) instead asks the renderer to draw the layers below at
  several sub-frame times and averages them. that is a real shutter: it blurs transform, camera and
  effect motion, in preview and export alike.
- effects and the tempo: `EffectClip.beat` links an effect to the tempo of a clip with sound (the sound under it, or one
  clip by id). `effectPassAt(clip, time, grid)` gets the grid from `engine/beatFx.ts` (cached per clips array) and, at
  draw time, multiplies the amount by a pulse that is 1 on every cycle line and falls off until the next, and, with the
  lock and an effect whose def has `sync` (a rate param in hz), restarts the look on every line and replaces the rate so
  one cycle of the effect is one beat cycle. nothing is baked into keyframes.
- transitions: `clip.transition` belongs to the INCOMING clip and is centered on the cut. each side is
  painted alone (frozen on its edge frame outside its own range) and mixed by a glsl
  `vec4 transition(vec2 uv, float p)`.
- 3d space: canvas pixels, x right, y down, +z away from the viewer, z = 0 is the canvas plane. the home
  camera sees the canvas plane exactly filling the frame, so a flat 3d clip at z = 0 looks identical to
  a 2d clip. a camera clip stores offsets from that home pose.
- text is laid out per glyph (`engine/text.ts`); 3d text goes through a cached texture.
- block text in 3d (`TextClip.extrude` on a 3d clip): the face is drawn without the flat extrude, and behind
  it a stack of planes with the silhouette of the text in the side color (`engine/textDepth.ts`), so the
  depth is real and turns with the clip. a flat text keeps the painted extrude.
- solids: `Spatial.shape` picks the mesh. capsule, prism, hexagon, star and heart are 2d outlines pushed
  out along z (`scene3d/outline2d.ts`); the clip's picture sits on the front and back, the sides take its edge.
- draw on (`ShapeClip.drawStart` / `drawEnd`, shares of the outline length, keyframable): only the stroke is
  cut (`engine/shapeTrim.ts`), the fill stays whole, an arrow keeps its head at the drawn end.
- attached clips: `clip.parent` is the id of another clip (or a camera). the renderer draws a child at its
  world pose (`engine/parent.ts` `worldTransform`): the parent's pose after keyframes and motions, at the
  time clamped into the parent's range, composed down the chain. a parent does not have to be visible.
  a camera parent pins a 3d clip to the lens (a hud). when ui code attaches or detaches a clip it writes
  the transform from `reparentTransform` in the same undo step so the clip stays where it is on screen.
  drags convert pointer deltas with `worldDeltaToLocal`.
- pivots: a clip's pivot (`Spatial.pivot`, box fractions) is its position: transform x / y / z say where the pivot is
  and attached clips count from it, so `engine/parent.ts` never sees it. only the picture hangs off it: `getClipBox`
  gives px / py, `pictureBox` moves a flat box to its middle, `clipModelMatrix` adds T(-px, -py, 0) after the spin.
  ui and mcp change a pivot through features/properties/pivotPlan.ts, which keeps the clip and its children in
  place; attaching goes through attachPlan.ts the same way.
- bend (`Spatial.bend`): a clip on a plane rolls round a tube of its own, along its width or height. the
  angle is keyable (`bend.angle`). the renderer draws a bent plane as a strip of 64 quads (`scene3d/meshes.ts`
  `bendStrip`) with one bent program (`scene3d/bend.ts` puts the bend in the vertex shader, the lit and the unlit
  plane share it), and every program keeps its own uniforms: a render without a bent plane makes the same calls as
  before. a 2d clip with a bend goes through the same renderer in its own layer place, seen from the home camera with
  no fog or light (`draw.ts` `drawBent2d`: bent 2d neighbours share one render, in track order). several clips bend as
  one when they have the same angle, keys and along, and a center and span fitted to the group
  (`features/properties/bendGroup.ts`). nothing is shared at draw time.
- a clip's picture goes through, in this order: the clip look (key, adjust, grade: `clip.chromaKey`, `clip.adjust`, `clip.grade`), the mask
  (`clip.mask`), then crop / corners / placement / blend. both helpers return a canvas that is only valid
  until the next call on the same channel ('preview' or 'export'), so cache keys for textures include
  `clipLookSignature` and `maskSignature`.
- the grade (`clip.grade`, `engine/grade.ts`) runs inside the look pass after key and adjust, before the premultiply.
  the curves are a 256 x 7 R32F table on texture unit 1 (texelFetch, a manual lerp, because R32F is not filterable),
  uploaded only when its key changes. the dither hashes the pixel, never the time. the grade effect pass: a `grade`
  effect def run by the effects runner, `effectPassAt` returns null for an inactive grade (no pass, no split 3d run).
  no webgl2 or a failed build: no grade, in preview and export alike.
- the grade's order inside the pass: key, adjust, l1 (a lut placed first), g1 wheels, g2 tone curves, g3 color curves, l2 (a lut placed
  last), g4 dither, premultiply. a lut (`ClipGrade.lut`) is a .cube table on texture units 2 (3d) and 3 (1d), RGB32F, read with
  texelFetch and the interpolation by hand (a 32 bit float is not filterable), tetrahedral for the 3d one. every lut program sets its
  sampler units right after link (`setLutUnits`): two sampler types on one unit are an error at draw. a neutral lut (mix 0, an identity
  table, a table not loaded or unreadable) is no bind, so the old program and the old pixels. the plain and the grade programs stay
  byte identical, a third is built on the first live lut (a failed build draws the grade without the lut, warned once). a grade
  effect with a lut runs the def 'grade-lut', which sits outside the registry (`defs/grade.ts`).
- the render scope and the tables per thread: `renderFrame` wraps its paint in `withLuts` when the resolver has `lut`, so nothing passes
  the resolver down through the look, the 3d paths or `effectPassAt`. outside a render `lutNow` gives null (thumbnails, the bench): no
  lut. one parser (`lib/cube.ts`) on every thread gives the same Float32Array and the same upload (`media/lutTables.ts`). the preview
  reads a table lazily and draws without it until it loads, then redraws (`onLutChange`). the export reads every lut first
  (`sources.ts` `loadExportLuts`, the workers get the blobs through `parallel.ts` and read them before the first frame). removing a lut
  media takes `grade.lut` off every clip like the sky: no history clear, an undo that names it again draws without it. the lut row
  lives in `features/properties/GradeLut.tsx` (plans in `lutPlan.ts`, save as .cube in `lutSave.ts`).
- per-clip motion blur (`clip.motionBlur`): the clip is painted several times at sub-frame times and
  averaged. only its placement is sampled, the picture stays the one of the frame. a 3d clip is drawn as
  its own 3d run once per sample into the same accumulator (the camera is not sampled: a camera move is
  blurred by the motion blur effect layer).
- depth of field (`CameraClip.focusStrength` and friends): the camera rig carries a focus (distance, range,
  strength; `engine/scene3d/focus.ts`). the 3d renderer blurs each fragment by how far it is from the focus
  distance (a disc of taps read at a matching mip level, the amount a share of the frame height so every
  backing size looks the same) and fades the mesh edge by the same amount. off = no extra cost. the scene
  view never shows it, flat 2d layers are never blurred.
- look at: a 3d clip can turn toward the camera (`lookAt` 'camera' / 'cameraY') or toward another clip
  ('clip' + `lookTarget`). it is applied last, in the world.
- fog (`project.fog`): 3d clips fade into a color with distance from the camera. 2d clips are untouched.
- light (`clip.lit` 0..1, `project.light`): a lit 3d clip is shaded by a sky dome (sky, horizon, ground) and one sun in linear light (`engine/scene3d/light.ts`, its shader twin is LIT_VS). without an own light and without a sky the dome is read off the project data behind the 3d clips: the background, the 2d shape clips under the lowest 3d clip and the fog; no pixels are read, so preview, export and export workers agree. a render with no lit plane uses the old program and costs what it did; a render with one uses a second program (compiled in the background after an unlit 3d frame of the same channel; a channel whose first 3d frame is already lit, like the lit room template at 0 s or an export that starts lit, waits for the link in that frame) where unlit planes get a light of 1. a plane gets one light from the cpu, a solid is lit per vertex from its mesh normals (`litShapeMesh`). 2d clips, outlines and helper lines are never lit. a motion blur on a 3d video uploads the frame once for all its copies (Plane3D.serial).
- sky (`project.sky`, `engine/scene3d/sky.ts`): a skybox, one cube map from image media of the project (one picture: a cross 4:3 or 3:4, a strip 6:1 or 1:6, cut into six sides; or six pictures, one per side, with quarter turns). the sides follow the gl cube table (px nx py ny pz nz, first row at t = 0) in the world with y flipped, so the home camera sees the front upright. it is drawn far away by a small program of its own (SKY_VS / SKY_FS: one triangle over the frame, a mat3 from clip position to cube direction, brightness as a gain, blur as a mip bias), behind every layer: inside the first run of 3d clips when that is the first thing that paints (no extra render), else alone right before the first thing that paints (one render and one drawImage). a temporal blend draws it in every sample. fog does not cover it. the cube is uploaded once per picture key and channel (faces up to 2048 px, 512 for the inset) with mips. the pictures come through the resolver (`SourceResolver.sky`): the preview reads them once at a face size of about twice the project height, the export does the same in `sources.ts` (workers get the blobs). a project without a sky makes exactly the calls it made before. lit 3d clips take their light from the sky (`light.ts skyLightOf`): a dome and a sun measured once from 32 px samples when the sky is set (`skyLight.ts`), turned and scaled with the sky, never read from pixels while rendering. six pictures named with words or numbers get a seam check (`skyFit.ts`) that may swap left and right or turn the top and bottom. removing a sky picture takes the sky off without clearing undo (a sky that comes back with an undo has its picture missing and is not drawn).
- groups (`clip.group`) are a selection aid only: clicking one member selects all of them.
- a split keeps the picture: clips that point at a cut clip (parent, look target, camera target, effect
  target) and lie after the cut are re-pointed to the right half (`repointSplitDependents`).
  `duplicateClips(ids, { sameTime })` makes copies that keep their time and go on a track above (alt + drag
  in the scene view).
- an effect on one clip (`EffectClip.target`): the effect is skipped by the adjustment layer walk. when its
  target is drawn, that clip is painted alone into a scratch canvas, the effects run on it and the result is
  laid into the stack with the clip's blend mode. each effect says what it does to the outline (`EffectDef.alpha`):
  keep (no field: colour, overlays and the looks that recolour in place, cut back to the clip's outline), moves
  (motion, blur, distortion and the looks that shift, bend, smear or glow: the shader gets the picture premultiplied
  and returns its own alpha, so the outline moves and spreads with the picture) and own (the chroma key: it makes
  see-through holes). a clip with only keep effects runs them as before. a clip with a moves or own effect runs all
  of them in one gpu run on the premultiplied picture (a keep effect in that run reads straight colour and is cut to
  the alpha at that point). on an adjustment layer every effect runs on the opaque frame as before, and on a
  see-through render (`opts.transparent`) it runs the way a clip's effects do, so the frame keeps its outline
  (`applyEffects`). an own effect
  without target is no adjustment layer: per frame it keys the nearest video or image clip below it (both sides of a
  transition), after that clip's own effects (`frameFx`). the two tracks can be anywhere in the stack. a 3d target is
  drawn as a run of its own. temporal effects with a target do nothing. a clip drawn frozen by a transition (before
  its start / after its end) keeps the effects of its edge frame.
- track mattes (`Spatial.matte`, `engine/matte.ts`): a picture clip names another picture clip, its matte clip, that decides where it
  shows (alpha, alpha inverted, luma, luma inverted). `matteTable(project)` is the one gate: null when no matte counts (the matte clip
  is a picture clip on a visible video track, has no matte of its own, is not the clip itself), cached per project, so a project
  without mattes pays one null check. the matte clip is not painted on its own: `visibleClipsAt`, `paintListAt`, `paintItemsAt`,
  `backdropShapes` and `pickFreezeTarget` skip it like a face source, and `neededClipsAt` keeps it ready while it plays (the export
  decodes a video one frame after the other). a key layer right above a matte clip keys it (`frameFx` binds it). a matted clip is a run
  of its own in `paintLayers`: `paintMatted` paints its whole alone picture and the matte clip's whole alone picture, at the time the
  matted clip is drawn at, into two scratch canvases per channel, cuts with destination-in or destination-out (luma is one pass through
  the existing alpha runner, no runner change), then lays the result into the frame with the clip's blend mode. a matte that does not
  count changes nothing. split and links: `repointLinks` names the right halves and the copies, `unlinkRemoved` takes the matte off a clip
  whose matte clip is deleted, and a matte clip is cut only when every clip it cuts across the cut can be cut.
- per-clip motion blur kinds (`clip.motionBlur.style`): 'even' averages the open shutter, 'trail' keeps the
  clip sharp and leaves a tail fading into the past, 'ghost' draws a few separate copies behind it.
- running numbers (`TextClip.counter`): `resolveVisual` writes the number into the text right after the
  keyframes (`resolveCounter`), so layout, caches and overlays see a plain text clip. ui code that measures
  a text clip does the same (`features/preview/attached.ts` `resolveShown`).
- things that run over the length of a clip carry on across a cut: a split and a head trim write `offset` +
  `fullDuration` on the counter, on the karaoke highlight (`TextHighlight`, read by `highlightProgress`) and
  `timeOffset` + `fullDuration` on effect clips, so both halves show what the whole clip showed.
- playback speed: the clock advances by `dt * rate` (`store/playback.ts`). the frame renderer never sees
  the rate. the preview's media elements follow it (playbackRate forward, pause + seek backwards, audio
  muted backwards and above 4x). the export ignores it.
- `releaseRenderResources(channel)` frees everything a channel holds (scratch canvases, clip look, masks,
  the 3d renderer, effect and transition runners). the export calls it when it ends; everything is rebuilt
  on the next use. channels: 'default' (the preview), 'export' (an OffscreenCanvas) and 'inset' (the small
  camera picture in the scene view, marked with `setCanvasChannel`), so they never resize each other's canvases.

## store rules

- the project is immutable. edit only through `useEditor` actions. never mutate objects you read from the store.
- every action records an undo step unless called with `{ skipHistory: true }`.
  for a drag / slider scrub: call `pushHistory()` once when the gesture really starts, then pass
  `skipHistory: true` on every update. one gesture = one undo step.
- `pushHistory()` only opens the step: it is written with the first `skipHistory` change that follows, so a
  gesture that changes nothing leaves undo and redo exactly as they were. to take back a half done gesture
  (escape during a drag, a plan that failed) call `rollback()`, never `undo()`: it only removes what was
  written since the last `pushHistory()`. undo and redo bring back the selection the step was made with.
- undo, redo and rollback keep what history does not hold (`keepLive` in editorStore.ts): the media list, marks included
  (they are media data, `MediaAsset.marks`, not history), the timeline in / out (`project.range`) and the heights of now
  (`keepHeights` in lib/trackTools.ts), as they are now.
- a track height is a view setting like the zoom: `setTrackHeights` writes it with no undo step (it joins an open gesture's step),
  and undo never moves the rows. the sync lock (`updateTrack`) and a reorder (`moveTrack`) are undo steps. one rule says which tracks
  move with an edit, `syncTrackIds` in lib/trackTools.ts: unlocked and (edited or sync lock on). `movingTracks` in syncShift.ts returns
  it, and `pairDrift` names the clips that would go out of sync with their mate, so the readout, the toast and the mcp answer can say so.
- the keyframe panel and the graph never edit keys one by one: `keyPlan.ts` and `graphPlan.ts` are pure planners that give whole
  `keyframes` records per clip, `setManyKeyframes` writes them in one mutate, so one gesture is one undo step. start, duration and track
  never change, so followers, groups and transitions are untouched. undo brings the key selection back (`followKeySel`). delete, copy,
  cut, paste, select all, esc and alt + arrows act on keyframes only while the panel has the focus (`keyPanelHasKeys`), else on clips.
- ids that point at other clips (`parent`, `lookTarget`, a camera's target, `group`, a matte clip) are kept right by the
  store: delete unlinks, duplicate and paste relink to the copies, `updateClip` refuses a parent loop and a bad matte.
  read them through `lib/links.ts`, which also guards against loops in old data.
- placement goes through `moveClips` / `trimClip` / `setClipSpeed` / `insertAsset` / `addText`.
  `updateClip` ignores `start`, `duration`, `trackId`, `trimStart`, `speed`.
- trims are plans: applyTrimPlan runs shrink, move, grow through the pure cores in one mutate; a drag replans from its start clips with from.
- a held nudge joins its first press's undo step (alt + arrows, `nudgeActions.ts`). a held , or . keeps one step per repeat, so the two frame view shows each step.
- zustand v5: a selector must return a stable reference. `useEditor(s => s.project.clips.filter(...))`
  causes an infinite render loop. select the stable slice and derive with `useMemo`, or use
  `useShallow` from `zustand/react/shallow`, or the hooks exported at the bottom of editorStore.ts
  (`useProject`, `useSelectedClips`, `useClip`, `useAsset`, `useCanUndo`, `useCanRedo`).
- outside react (event handlers, engines) use `useEditor.getState()` / `usePlayback.getState()`.

## performance rules (these are requirements, not suggestions)

the editor has an on-screen fps counter. it has to stay at the display refresh rate while playing,
scrubbing, dragging clips and zooming, with dozens of clips.

1. no react state updates per animation frame. `usePlayback` `time` changes every frame while playing:
   never select it in a component that renders more than a tiny leaf. for the playhead, timecode text,
   canvas redraws etc. use `usePlayback.subscribe(...)` and write to the dom / canvas directly through refs.
2. moving things (playhead, drag ghosts, snap lines) are positioned with `transform: translate3d(...)`,
   not `left/top/width`, and never trigger layout of their siblings.
3. components that render per clip / per track / per asset are wrapped in `React.memo` and receive stable
   props (the clip object itself, primitives, stable callbacks). dragging one clip must not re-render the others.
4. pointer-move work is coalesced to one update per animation frame (requestAnimationFrame throttle).
5. no layout reads (`getBoundingClientRect`, `offsetWidth`...) inside per-frame loops. measure once at
   gesture start or with a `ResizeObserver`.
6. canvases: backing store = css size x devicePixelRatio, capped so it never exceeds what is useful
   (the preview never allocates more pixels than the project resolution). redraw only when something changed.
   long timeline canvases only draw the visible range.
7. heavy work stays off the interaction path: thumbnails, filmstrips and waveforms are computed lazily,
   one at a time, cached per asset, and never block a drag or playback. decode/peaks work yields to the
   main thread (or runs in a worker). a filmstrip picture costs one decode where a key frame lies inside its
   slot (`media/stripPlan.ts`, the strip carries the real time of every picture) and is shrunk on the gpu
   (`media/shrink.ts`). waits that are not work have no place here: no cache lookup for a file imported in this
   session (indexeddb has one queue per site and it is busy copying that file), no `toBlob` for small pictures.
8. media elements are pooled and reused. while playing, do not seek a video every frame: let it play and only
   correct when it drifts (> ~0.15 s) from the clock. paused, a drag of the playhead is not a row of seeks either:
   a video element starts every seek at a key frame, which is 60 to 100 ms per picture with a 4k file (6 to 10
   pictures a second on screen). the first move that finds the element still seeking opens a scrub feed for the
   clip (`features/preview/scrubFeed.ts`): a decoder of its own, the one the export uses, that keeps decoding on
   while the playhead moves forward and starts at the key frame before the wanted time after a jump (the frames
   on the way are shown as they come). the engine draws the feed's frame only while it is nearer to the wanted
   time than the frame the element shows (`scrubPlan.feedIsNearer`, the element's frame is known from
   requestVideoFrameCallback), and while the feed leads the element does not seek at all: it goes to the playhead
   once, `SETTLE_MS` (60 ms) after the last move, so the resting picture is the element's as before (checked: the same
   pixels as a plain jump to that time). moving backwards no decoder can keep going, so the feed
   decodes the stretch behind the playhead once (a webcodecs decoder of its own, from the key frame before it)
   and keeps those frames as image bitmaps, up to 640 mb of them (`scrubPlan.BACK_BYTES`). the playhead walks
   back through them, and when half are used up the stretch before is decoded. a faster drag keeps only every
   nth frame, a drag too fast for that and files above 1440p (too few frames fit, and a main thread decoder is
   no faster than the element there) get the element alone, as do files the picture is turned in. see-through
   and hdr video, files whose first frame is not at 0 and files the decoder cannot read stay with the element
   in both directions. the feed gives its decoders, canvases and bitmaps back after 3 s without a move and when
   playback starts.
9. event listeners on `wheel`/`touch` that do not call preventDefault are passive. clean up every listener,
   observer, object url, raf and ImageBitmap you create.
10. painters tap their picture (scopeTap.ts); nothing listens while the scopes and the probe are closed.
11. the keyframe panel and its graph mount only while open and draw only on a change; the loudness strip taps the output only while it is open and on screen.

## visual rules (monochrome, high contrast, flat)

- the ui is monochrome: neutral grays, white accent on the black theme and black accent on the white theme.
  `lib/appearance.ts` sets `data-theme="dark|light"` on `<html>` (auto follows the system) and an optional
  tint (`--tint-h`, `--tint-s`) that every token in `styles/theme.css` mixes in. the user controls both in settings.
- every color must work in BOTH themes and with any tint. colors only through the tokens in `styles/theme.css`:
  never hardcode hex/rgb/oklch values in component css or inline styles. the only non-gray tokens are
  `--danger`, `--warn` (destructive actions, the fps health dot).
- no glow of any kind: no `box-shadow`, `text-shadow`, `filter: blur/drop-shadow`, `backdrop-filter`.
- no gradients. solid fills only. depth = surface tokens + 1px borders.
- four stated exceptions: the wallpaper layer may blur its picture (`#ncut-wallpaper`, one static layer behind the app),
  the mcp cursors have 8 hues (`features/mcp/mcpCursors.css`), because several agents have to be told apart,
  the scopes (features/preview/scopePlot.ts) and the probe swatch draw measured colors on black in both themes, and
  the graph's lines are colored by value (`features/timeline/graph.css`, the `--graph-*` tokens, set for both themes), so a line is told from its neighbour.
- the trim cursors (`features/timeline/trimCursors.ts`) are 24 px svg data urls drawn black under white by color name, because a css cursor image cannot read tokens and black under white reads on both themes.
- wallpaper: while `<html data-wallpaper="on">` the tokens `--surface-0..5` are the solid colors (`--solid-0..5`) at the
  user's panels percentage, so a surface is see-through without any selector knowing about it. anything that floats
  over other content or sits over scrolling content (menus, dialogs, toasts, sticky heads, inputs, media thumbs) must
  stay solid: add its root to the list in `styles/theme.css` that sets the surface tokens back, or use `--solid-N`.
  code that draws on a canvas with a surface color reads `--solid-N`.
- canvases that draw with token colors read them through a resolver that is invalidated on the
  `ncut:appearance` window event (see `features/timeline/view.ts` cssVar) and redraw.
- the font is kode mono everywhere (`--font`, bundled via @fontsource/kode-mono). it is monospace and wide:
  labels must truncate with ellipsis instead of overflowing. 12px base text, compact 28px controls, small radii, lowercase copy, no emojis.
- reuse the classes from `styles/base.css` and the components in `components/ui/` before writing new control styles.
- icons: `lucide-react`, 14-16px. check an icon exists in the installed version before using it.
- every interactive control says what it is and works with the keyboard: icon only controls, handles and anything with a key use `tip()` (features/shell/tip.ts, drawn by components/ui/tips.ts); others may keep a `title`. an element with `tip()` never also gets a `title`, and no component sets `aria-describedby` on it. keys in a tip or a menu come from shortcuts.ts, never typed by hand. words follow the word list in docs/FEATURES.md. focus ring = the global 1px accent outline.

## feature css

each feature keeps its own stylesheet next to its components (for example `features/timeline/timeline.css`)
and imports it from its root component. prefix class names with the feature name (`.timeline-...`, `.media-...`)
to avoid collisions. do not edit `theme.css` / `base.css` from a feature: if a token or shared class is missing,
add it locally and mention it in your report.

## export (features/export/)

`exportProject` in `exporter.ts` is the only entry. it picks one of three ways and every faster way falls back to the
next one, so an export never fails because a fast path did not work (the dialog then says the file was made the
slower way).

- one thread (the plain path): render a frame with the engine on an OffscreenCanvas, hand it to the encoder, mux
  with mediabunny. always there, used for short exports and as the last fallback.
- in parts (`runParts`): `parallel.ts` cuts the frames into parts that start on a key frame of the finished file
  (`planSegments`, `keyGroupOf`, `keyFrameIndex`: the same key frame rhythm as one thread, also at 23.976 / 29.97),
  `SegmentPool` gives them to web workers (`exportWorker.ts`), each worker renders and encodes its part
  (`segment.ts`, with a 24 frame run-in so the encoder is warm at the cut) and the main thread joins the packets in
  order into the one file and mixes the sound. 3 workers up to 1080p, 2 above: more adds nothing, the limit is the
  gpu process. the pool only runs `runAhead` parts ahead of the join and a joined part is released, so memory stays
  flat. a worker that does not start is dropped, one that goes silent fails the pool (watchdog), then the plain
  path takes over. a part says `alive` (at most once a second) while it renders run-in frames and after its sources
  opened, so the watchdog does not take a part with very slow frames for a stalled one.
- what may not run in a worker is found before any worker starts: `mediaCheck.ts` looks at the image files (magic
  bytes) and asks the video decoder about each video file. workers are strict about media (`strictVideo`,
  `strictImages`): a file they cannot read fails the part instead of leaving a black frame.
- the gpu encoder (`encoderSetup.ts`): chromium on windows only offers the hardware h264 / hevc / av1 encoder up to a
  frame rate per size (full hd up to 120 fps, bigger up to 30 fps) and silently encodes on the cpu above that. above
  1920x1088 the parts tell the encoder a rate it takes (30 / 60 / 120), stamp the frames on that grid and scale the
  bitrate so the bits per frame stay the same. the join writes the real times and raises the h264 level in the
  track description and in the stream to the true one (`avcLevel`, `raiseAvcLevel`). such an export always goes
  through parts, even as one part. at full hd and below the software encoder is as fast, so nothing changes there.
- big files (`sink.ts`): an export expected to be 256 mb or more is written to the origin private file system
  (folder `ncut-exports`) while it is made, the mp4 index still at the front (`fastStart: 'reserve'`). the result is
  a blob backed by that file. a cancel or failure removes it (and its `.crswap` swap file), only the newest one is kept, leftovers go at
  start. a page holds the web lock `ncut-export:<file>` while it owns a file and the cleanup skips files with a held
  lock, so a second window never removes the export of the first.
- the dialog stops a running export when another project is opened (or it closes) and ignores whatever that run
  reports afterwards.
- gif (`gifPlan.ts`, `gifPool.ts`, `gifWorker.ts`): without video clips up to 8 workers render, index and compress
  their own frames (`parts`), with video the main thread draws and the workers index and compress (`pool`). the
  bytes are the same as on one thread.
- the dialog asks the browser what it can encode for the chosen size, frame rate and quality. the answers are
  kept for the session (`planMemo.ts`, only a yes) and the first question after a quiet moment is not debounced, so
  the export button is ready at once when the dialog opens.
- the sound mix (`audioMix.ts`): clipSchedule is exactly what mixChunk schedules for one clip in a mix window, pure, so node tests compare two mixes bit for bit. the fader, pan and output level come from lib/mix.ts, the same rule as the preview. clipSchedule schedules the head too: a clip in a playing crossfade starts before its own start (`soundIndex`, `soundGainPoints`), and a clip without a crossfade gets the exact old numbers.
- delivery (`delivery.ts`, `deliveryProbe.ts`, `deliveryArgs.ts`, `alphaNotes.ts`, `frameFit.ts`, `AdvancedExport.tsx`, `useDeliveryStatus.ts`): `ExportOptions.delivery` holds every advanced choice (codec, bitrate, key frame interval, size and fit, audio codec, bitrate and rate, transparent). no delivery means `DEFAULT_DELIVERY`, which is today's path: the same planner calls, the same canvases, no new job keys. the choices are saved per browser, never in the project. the probes run only while the advanced part is open (closed, only a set codec the plan said no to is asked). a size of another shape than the project is drawn at the project's shape on a helper canvas and placed 1:1 (`frameFit.ts`: fit with bars, fill with the edges cut), so whole picture effects match the preview and every path agrees.
- the alpha path (a see-through webm or png, `transparent`): `renderFrame` clears instead of filling, the frame canvas has alpha, see-through video is decoded with its alpha, the encoder gets alpha 'keep' and `canBeTransparent`, the join keeps the packets' `sideData`, and `checkAlphaFile` reads the file back and warns when the browser dropped the alpha. `alphaNotes` names what cannot stay see-through (the format, a sky, a blend over nothing). an effect on everything below keeps the outline on a see-through render (`applyEffects`). the tell-the-encoder-a-rate path of `encoderSetup.ts` is never used for transparent. the rules below hold at the default delivery.
- the loudness output stage (`audioPump.ts`, `outputPlan.ts`, `lib/limiter.ts`): the pump gives the mix to the audio source and, when the export has a loudness target or a peak limit, runs it through `createOutputStage`: a gain and a limiter only past the ceiling, its state carried across the 30 s chunks and 1 s slices. off is off: no choice means no measure and no stage, the pump runs the old body, and a choice that changes nothing (a gain under 0.05 db, no peak over) makes no stage either, so the samples are bit identical. the gain is planned on a measure of the same mix (`measureMix.ts`, the export's own `createAudioMixer`, rate and range) kept with a trace of its blocks, so blocks crossing the -70 gate count. a measure is cached by `soundSignature` (every sound field of the project in the range), shared by the mixer strip, the dialog, the export and mcp, and a run in flight is shared too. the sound is mixed on the main thread only, so every way gives the same samples. the delivery and loudness choices are saved per browser, never in the project.
- the live loudness (`features/media/mixer/loudnessTap.ts`): the preview adds only `audioOut()` in `meterTaps.ts` (the output level node), and a tap is built from it only while the strip is held, open and on screen. nothing in `audioMix.ts` knows about it. no live limiter.
- rules for changes here: the picture must stay identical to one thread (the 3d renderer has a run to run noise
  of a level or two on a handful of pixels, nothing else may differ), the file must keep its frame count, key frame
  rhythm, codec string and duration, and every new path needs its fallback. reference frames are only comparable
  inside one electron process (gpu process state), so a/b both builds in the same run.

## desktop shell (electron/)

the exe is the built web app (`dist/`) in one electron window. the only code in `src/` that knows about electron is
`src/lib/shell.ts`.

- `electron/main.cjs` the main process: registers the `app://ncut` origin and serves `dist/` from it (never a file
  outside the folder), sends the content security policy with the page, creates the window, remembers its place
  and the last save folder in `window.json` (userData).
- `electron/rules.cjs` every decision as a pure function (url to file, what may navigate, permissions, file names,
  window placement, shell keys), tested in `electron/rules.test.mjs`.
- the taskbar pin: the portable exe unpacks into a new temp folder on every start and runs the app from there, so
  a pin made from the running window would point at a file that is gone after closing. `createWindow` gives the
  window its relaunch details (`rules.taskbarDetails` -> `setAppDetails`): app id, the file to start and to take the
  icon from. that is `PORTABLE_EXECUTABLE_FILE` (set by the portable starter) when it is a real exe, else the exe
  that runs. packaged windows builds only.
- the page has no node access and no network (csp `connect-src 'self' blob: data:`, no inline scripts). it may ask
  for two permissions only: full screen and the installed fonts. new windows and navigation away are refused,
  web links open in the system browser.
- `electron/preload.cjs` (sandboxed) exposes one frozen object, `window.ncutShell`: taskbar progress, keep awake,
  flash the taskbar button, show the last saved file, a callback when a download was saved, a callback for a project
  file the app was opened with, and `ready()`. the page only sends numbers and booleans, never a path or a url.
  every ipc handler in `main.cjs` goes through `trustedWindow()`: the sender must be the top frame of the app origin
  (`rules.isTrustedSender`), bad input is dropped, nothing throws.
- `src/lib/shell.ts` is the only page-side entry to it. in a browser tab `shell.available` is false and every call is
  a no-op, so no feature may touch `window.ncutShell` anywhere else.
- two globals are the rest of the bridge, set in `store/session.ts`: `window.__ncutBusy()` returns a sentence while work
  would be lost (`lib/busy.ts`, the export dialog marks itself) and `window.__ncutBeforeClose()` writes the last
  autosave. the shell calls both when the window closes. in a browser tab `beforeunload` uses the same busy flag.
- the window is shown when the page says `ready(dark)` once its first screen is in the page (`App`, a plain task
  after the first render: a window that was never shown gets its first animation frame about 300 ms late), not at
  `ready-to-show` (the empty page), and after `SHOW_FALLBACK_MS` (1.5 s) anyway or when the load fails, so a broken
  page never leaves an invisible window. the gpu needs a moment longer for the first paint, until then the window
  shows its own background: `rules.windowBackground` gives the page's background color for the theme the page had
  the last time (`dark` in `window.json`), or for the system's setting on the first start.
- `.ncut` is a registered file type (electron-builder `fileAssociations`). a double click, a file dropped on the exe or a
  second start passes the path on the command line; `main.cjs` reads it (regular file, `.ncut`, size cap) and holds it
  until the page called `ready()`, then sends `{ name, bytes }`. `main.tsx` subscribes with `shell.onOpenFile` first
  (`features/shell/openShellFile.ts`), `App` calls `ready()` later. the file goes through `importProjectFile` like
  the projects screen's "import project" and the new project opens with `openProjectById` (which saves the one that is
  open). a failure is the same error toast as a failed import.
- files the app serves: `rules.cacheControlFor` gives html `no-cache` and the content hashed files under `assets/`
  `public, max-age=31536000, immutable`. nothing else gets a cache header. the csp is sent with every html file.
- files the app hands out (`<a download>` on a blob) become a save dialog through `will-download`.
- full speed in the background: windows runs the processes of a minimized or covered window slower (power
  throttling), measured 10 to 20 % on an export. while a window holds the keep awake blocker, `syncExportSpeed()` in
  `main.cjs` starts `ncut-qos.exe` (`electron/qos.cs`, built by `scripts/build-qos.cjs` with the c# compiler that is
  part of windows, shipped next to the app through `extraResources`, calls run one after another, only the newest
  wanted state runs) with the app's own process ids
  (`rules.qosArgs`: digits only). it switches the throttling off for them and hands it back when the export ends.
  without the helper everything works, only slower in the background.
- auto update (docs/UPDATE.md): `electron/update.cjs` (`createUpdater`, everything electron-ish handed in so it tests in
  node) and `electron/updateRules.cjs` (pure: versions, reading the release answer, which addresses may be asked, the
  state for the page). main asks the github releases api, downloads the asset of its kind (`installed`: the setup exe,
  `portable`: the portable exe, `manual`: the plain folder only says a version is out, `none`: dev) into
  `<userData>/updates`, believes it only with the size and sha256 the api names, and applies it in `will-quit`: the
  setup exe runs silently, the portable exe is swapped by `ncut-swap.exe` (`electron/swap.cs`, built with
  `ncut-qos.exe`) after the app has closed, because windows does not let a running portable exe be renamed. main may
  only use electron and node builtins here (no `node_modules` in the app). the page gets `window.ncutShell.update`
  (`shell.update` in `src/lib/shell.ts`), sends nothing but booleans and shows the state in
  `components/ui/UpdateSettings.tsx` (texts in `updateText.ts`).
- packaging: `electron-builder` config in `package.json` (`build`): only `dist/`, `electron/` and `package.json` go
  into the asar, fuses turn off run-as-node / node options / inspect and turn on asar integrity.
- testing the exe: start it with `--remote-debugging-port=9334 --user-data-dir=<temp folder>` and drive the page
  over the chrome devtools protocol. native dialogs (open, save, message box) block the window until answered.

## dev hook

in dev builds `window.__ncut = { useEditor, usePlayback, useUi, useSource, session, importFiles, mcp, rig, fx, mix, loudness, scopes, editTargets, keys, graph }` is available for testing.
`fx` has the effect and transition registries plus `checkEffects()` / `checkTransitions()`, which compile
every shader in the browser and return the ones that fail (an empty list = all good).
`useSource` is the source view's store, `mix` has `useSolo` and the sound routing counters (`debug`), `scopes` has the scope
counters (`debug`) and `useScopes`, `editTargets` is the three point edit targets store.
`mix.debug` also counts the sound twins of a crossfade (`twins`). `loudness` (`loudnessDebug`) counts live taps, tap reads, measures and cache
hits, and has `samples(l, r, rate)` (measure two sample arrays) and `mix(start?, end?, rate?)` (measure the mix, the same cache as the strip).
`keys` has `useKeyPanel` (the panel's prefs and open state) and `debug` (draws, last draw time, rows). `graph` has `useGraph` (kind, hidden
lines, windows) and `debug` (draws, last draw time, lines, segments).

`window.__ncut.bench` (`src/dev/bench.ts`, dev builds and `vite build --mode bench --outDir dist-bench`) makes test
footage and projects, exports them with the options of `exportProject` and reports frames per second, the workers
used, the encoder rate and whether the file went to disk (`export`, `fileCheck`, `golden`). start the desktop
window on a bench build (`--dev-url=`) with `--remote-debugging-port` to measure the real thing. `litScene` builds the lit test scene (lit on or off, own light, fog, a video screen with motion blur) and `coldFrame` times a first frame on a fresh renderer. `skyScene` builds that scene in front of a labelled skybox (in the first 3d run, or alone under a 2d clip) and the bench resolver hands it to render, coldFrame and grab.
