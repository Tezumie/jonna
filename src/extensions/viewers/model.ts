// The 3D model viewer: a dock view "modelView" with state `{ path }` for .glb / .gltf / .obj /
// .stl / .ply, drawn with three (MIT) in a WebGL canvas: orbit, pan and zoom, the model framed
// from its bounding box, neutral light, a ground grid, wireframe, and glTF animations.
//
// Nothing is fetched (the window's CSP allows no fetch of blob: addresses): every file is read
// through fsIpc and handed to the loaders' `parse`. A glTF with files beside it is packed into one
// binary glTF in memory first (modelFormats.ts), and its pictures load through <img> elements.
//
// The engine loads on first use as its own chunk. A hidden view holds no WebGL context (a window
// gets about sixteen): it's released in onHide and made again in onShow; the model stays parsed.

import type * as Three from "three";
import type { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import type { Json } from "../../core/dock/index";
import { h, on } from "../../core/dom/index";
import { fsIpc } from "../../core/ipc/fs";
import { DisposableStore } from "../../core/lifecycle/index";
import { dirname, isNetworkPath, resolveInRoot } from "../../core/paths/index";
import { icon } from "../../ui/Icon";
import { setTooltip } from "../../ui/Tooltip";
import type { DockViewDescriptor } from "../../workbench/dock/views";
import type { WorkbenchServices } from "../../workbench/services";
import {
  blendChannel,
  gltfExternalUris,
  gltfIsSelfContained,
  gltfUriToRelativePath,
  gridFor,
  isGlb,
  looksLikeText,
  type ModelFormat,
  missingDecoders,
  modelFormatName,
  modelFormatOf,
  packGlb,
  parseMtlColors,
  readGltf,
  sizeLabel,
  sniffObj,
  summaryParts,
} from "./modelFormats";
import { FileView, fileDescriptor } from "./views";

export const MODEL_EXTENSIONS = [".glb", ".gltf", ".obj", ".stl", ".ply"];

/**
 * The largest file read. The whole file is in memory while it's parsed, then its geometry again
 * as typed arrays and once more on the graphics card: about three times its size at the peak for
 * a binary format, which a 200 MB file still fits in the webview's process.
 */
const MAX_BINARY_BYTES = 200 * 1024 * 1024;
/**
 * Text formats (.obj, a .gltf's JSON, ASCII .stl / .ply) cost several times more: the text is a
 * string, split into lines and numbers, before any geometry exists.
 */
const MAX_TEXT_BYTES = 64 * 1024 * 1024;

const MAX_PIXEL_RATIO = 2;
const FIELD_OF_VIEW = 40;

type ThreeModule = typeof Three;

interface Kit {
  THREE: ThreeModule;
  OrbitControls: typeof OrbitControls;
  RoomEnvironment: typeof import("three/examples/jsm/environments/RoomEnvironment.js").RoomEnvironment;
}

let kitLoading: Promise<Kit> | null = null;

/** The engine, loaded once (its own chunk); the loaders come per format, in `parse…` below. */
function loadKit(): Promise<Kit> {
  kitLoading ??= Promise.all([
    import("three"),
    import("three/examples/jsm/controls/OrbitControls.js"),
    import("three/examples/jsm/environments/RoomEnvironment.js"),
  ]).then(
    ([THREE, controls, room]) => ({
      THREE,
      OrbitControls: controls.OrbitControls,
      RoomEnvironment: room.RoomEnvironment,
    }),
    (err: unknown) => {
      // A failed load can be tried again by the next view.
      kitLoading = null;
      throw err;
    },
  );
  return kitLoading;
}

/** Something to tell the reader instead of a model, with an optional way on. */
class ModelNotice extends Error {
  constructor(
    message: string,
    readonly action?: { label: string; run: () => void },
  ) {
    super(message);
  }
}

interface Parsed {
  root: Three.Object3D;
  clips: Three.AnimationClip[];
  format: string;
}

interface Model extends Parsed {
  bytes: number;
  triangles: number;
  vertices: number;
  materials: number;
  mixer: Three.AnimationMixer | null;
  /** The model's bounds: where the camera looks and how far away it stands. */
  center: Three.Vector3;
  radius: number;
  floor: number;
  extent: number;
}

/** What exists only while the view is shown: the canvas and its WebGL context. */
interface Surface {
  canvas: HTMLCanvasElement;
  renderer: Three.WebGLRenderer;
  environment: Three.WebGLRenderTarget;
  listeners: DisposableStore;
}

export interface ModelViewInfo {
  status: "loading" | "ready" | "message";
  /** What is shown instead of a model (too large, damaged, no WebGL…). */
  message: string | null;
  format: string;
  triangles: number;
  vertices: number;
  materials: number;
  animations: number;
  wireframe: boolean;
  grid: boolean;
  playing: boolean;
}

const exactBuffer = (bytes: Uint8Array): ArrayBuffer =>
  (bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
    ? bytes.buffer
    : bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)) as ArrayBuffer;

const errorText = (err: unknown): string => (err instanceof Error ? err.message : String(err));

export class ModelView extends FileView {
  private readonly summary = h("span", { class: "model-summary" }, "Loading…");
  private readonly buttons = h("div", { class: "model-actions" });
  private readonly stage = h("div", { class: "model-stage" });
  private readonly notice = h("div", { class: "model-notice", hidden: true });
  // The buttons run the view's actions as the command (`viewer.action`), as an agent would.
  private readonly resetButton = this.button("scan", "Reset view", () => this.act("resetView"));
  private readonly wireButton = this.button("box", "Wireframe", () =>
    this.act("wireframe", !this.wireframe),
  );
  private readonly gridButton = this.button("hash", "Grid", () => this.act("grid", !this.gridOn));
  private readonly playButton = this.button("play", "Play animation", () =>
    this.act("play", !this.playing),
  );

  private kit: Kit | null = null;
  private scene: Three.Scene | null = null;
  private camera: Three.PerspectiveCamera | null = null;
  private controls: OrbitControls | null = null;
  private grid: Three.GridHelper | null = null;
  private model: Model | null = null;
  private surface: Surface | null = null;
  /** Materials made here for files without their own: their color follows the theme. */
  private readonly themed = new Set<Three.MeshStandardMaterial | Three.PointsMaterial>();
  /** blob: addresses the glTF loader made for pictures (it leaves a failed one behind). */
  private readonly blobUrls = new Set<string>();
  /** The listeners of the message shown now. */
  private readonly noticeListeners = this.store.add(new DisposableStore());
  /** The message is about drawing, not the file: coming back to the tab tries again. */
  private drawingFailed = false;

  private status: ModelViewInfo["status"] = "loading";
  private message: string | null = null;
  private wireframe = false;
  private gridOn = true;
  private playing = false;
  private framed = false;
  private frame = 0;
  private lastTick = 0;
  private loadToken = 0;
  private mtime = -1;

  constructor(path: string, services: WorkbenchServices) {
    super(path, services, "model-view");
    this.buttons.append(this.playButton, this.wireButton, this.gridButton, this.resetButton);
    this.buttons.hidden = true;
    this.playButton.hidden = true;
    this.element.append(
      h("div", { class: "viewer-info model-info" }, this.summary, this.buttons),
      this.stage,
      this.notice,
    );
    this.stage.setAttribute("aria-label", "3D model. Drag to orbit, scroll to zoom");
    this.store.add(on(this.stage, "dblclick", () => this.act("resetView")));
    this.store.add(services.theme.onDidChange(() => this.applyTheme()));
    const resized = new ResizeObserver(() => this.resize());
    resized.observe(this.stage);
    this.store.add({ dispose: () => resized.disconnect() });
    this.store.add({
      dispose: () => {
        this.loadToken++;
        this.releaseSurface();
        this.disposeModel();
        this.controls?.dispose();
        this.grid?.geometry.dispose();
        (this.grid?.material as Three.Material | undefined)?.dispose();
        for (const url of this.blobUrls) URL.revokeObjectURL(url);
        this.blobUrls.clear();
      },
    });
    void this.load();
  }

  // ---- What commands call ----

  override viewerInfo(): Json {
    return { kind: "model", ...this.info() };
  }

  /** "resetView", "wireframe" (on / off), "grid" (on / off), "play" (on / off). */
  override viewerAction(action: string, value?: unknown): unknown {
    if (action === "resetView") this.resetView();
    else if (action === "wireframe")
      this.setWireframe(value === undefined ? !this.wireframe : !!value);
    else if (action === "grid") this.setGrid(value === undefined ? !this.gridOn : !!value);
    else if (action === "play") this.setPlaying(value === undefined ? !this.playing : !!value);
    else return super.viewerAction(action, value);
    return this.viewerInfo();
  }

  info(): ModelViewInfo {
    const m = this.model;
    return {
      status: this.status,
      message: this.message,
      format: m?.format ?? "",
      triangles: m?.triangles ?? 0,
      vertices: m?.vertices ?? 0,
      materials: m?.materials ?? 0,
      animations: m?.clips.length ?? 0,
      wireframe: this.wireframe,
      grid: this.gridOn,
      playing: this.playing,
    };
  }

  /** The camera back where the model fills the view. */
  resetView(): void {
    const { model, camera, controls, kit } = this;
    if (!model || !camera || !controls || !kit) return;
    const width = this.stage.clientWidth || 1;
    const height = this.stage.clientHeight || 1;
    camera.aspect = width / height;
    const vertical = kit.THREE.MathUtils.degToRad(camera.fov);
    const horizontal = 2 * Math.atan(Math.tan(vertical / 2) * camera.aspect);
    // The bounding sphere fits the narrower of the two angles, with a little air.
    const distance = (model.radius / Math.sin(Math.min(vertical, horizontal) / 2)) * 1.08;
    camera.near = distance / 200;
    camera.far = distance * 200;
    camera.position.set(1, 0.62, 1).normalize().multiplyScalar(distance).add(model.center);
    camera.updateProjectionMatrix();
    controls.target.copy(model.center);
    controls.minDistance = distance / 100;
    controls.maxDistance = distance * 20;
    controls.update();
    this.framed = true;
    this.invalidate();
  }

  setWireframe(on: boolean): void {
    this.wireframe = on;
    this.model?.root.traverse((object) => {
      const mesh = object as Three.Mesh;
      if (!mesh.isMesh) return;
      for (const material of Array.isArray(mesh.material) ? mesh.material : [mesh.material])
        if ("wireframe" in material) (material as Three.MeshStandardMaterial).wireframe = on;
    });
    this.syncButtons();
    this.invalidate();
  }

  setGrid(on: boolean): void {
    this.gridOn = on;
    if (this.grid) this.grid.visible = on;
    this.syncButtons();
    this.invalidate();
  }

  /** Plays or pauses the file's first animation; nothing to play leaves it off. */
  setPlaying(on: boolean): void {
    this.playing = on && this.model?.mixer != null;
    this.lastTick = 0;
    this.syncButtons();
    this.invalidate();
  }

  busy(): boolean {
    return this.status === "loading";
  }

  // ---- Loading ----

  private async load(): Promise<void> {
    const token = ++this.loadToken;
    const current = () => token === this.loadToken && !this.store.isDisposed;
    this.setStatus("loading", null);
    try {
      const format = modelFormatOf(this.path);
      if (!format) throw new ModelNotice("This file type can't be shown as a 3D model.");
      const stat = await fsIpc.stat(this.path);
      if (!current()) return;
      this.mtime = stat.mtimeMs;
      const text = format === "obj" || format === "gltf";
      this.checkSize(stat.size, text);
      const bytes = await fsIpc.read(this.path);
      if (!current()) return;
      // An ASCII .stl / .ply is known only now.
      if (!text && format !== "glb" && looksLikeText(bytes)) this.checkSize(bytes.length, true);
      if (format === "obj") this.checkObj(bytes);
      const kit = await loadKit();
      if (!current()) return;
      const parsed = await this.parse(kit, format, bytes);
      if (!current()) {
        this.disposeTree(parsed.root);
        return;
      }
      this.show(kit, parsed, bytes.length);
    } catch (err) {
      if (!current()) return;
      // A changed file that can't be read any more: the model shown was the old one.
      this.disposeModel();
      const notice = err instanceof ModelNotice ? err : null;
      // The loaders' own errors name their classes; the reader needs the plain cause.
      this.showMessage(
        notice
          ? notice.message
          : `This file can't be shown: it may be damaged or not a model. (${errorText(err).replace(/^THREE\.\w+:\s*/, "")})`,
        notice?.action,
      );
    }
  }

  private checkSize(size: number, text: boolean): void {
    const limit = text ? MAX_TEXT_BYTES : MAX_BINARY_BYTES;
    if (size > limit)
      throw new ModelNotice(
        `${sizeLabel(size)} is too large to show here (limit ${sizeLabel(limit)}${text ? " for text formats" : ""}): the whole model is held in memory.`,
      );
  }

  /** `.obj` is also what compilers call their object files: those go to the hex viewer. */
  private checkObj(bytes: Uint8Array): void {
    const kind = sniffObj(bytes);
    if (kind === "compiled")
      throw new ModelNotice("This is a compiled object file, not a 3D model.", {
        label: "Open in hex viewer",
        run: () =>
          void this.services.dispatcher
            .execute("editor.reopenWith", { path: this.path, with: "hex" })
            .catch(() => {}),
      });
    if (kind === "unknown") throw new ModelNotice("This file has no 3D model in it.");
  }

  private parse(kit: Kit, format: ModelFormat, bytes: Uint8Array): Promise<Parsed> {
    if (format === "glb" || format === "gltf") return this.parseGltf(kit, format, bytes);
    if (format === "obj") return this.parseObj(kit, bytes);
    if (format === "stl") return this.parseStl(kit, bytes);
    return this.parsePly(kit, bytes);
  }

  private async parseGltf(kit: Kit, format: ModelFormat, bytes: Uint8Array): Promise<Parsed> {
    const parts = readGltf(bytes);
    const missing = missingDecoders(parts.json);
    if (missing.length > 0)
      throw new ModelNotice(
        `This model uses ${missing.join(" and ")}, which can't be decoded here.`,
      );
    let data = bytes;
    if (!(isGlb(bytes) && gltfIsSelfContained(parts))) {
      const { files, unusable } = gltfExternalUris(parts.json);
      const first = unusable[0];
      if (first !== undefined)
        throw new ModelNotice(
          `This model points to "${first.slice(0, 120)}", which isn't a file beside it.`,
        );
      data = packGlb(parts, await this.readBeside(files, bytes.length));
    }
    const { GLTFLoader } = await import("three/examples/jsm/loaders/GLTFLoader.js");
    const loader = new GLTFLoader();
    // Pictures through <img> (allowed for blob: and data:), not through fetch (not allowed).
    loader.register((parser) => {
      const textures = new kit.THREE.TextureLoader(parser.options.manager);
      const load = textures.load.bind(textures);
      textures.load = (url, ...rest) => {
        if (url.startsWith("blob:")) this.blobUrls.add(url);
        return load(url, ...rest);
      };
      parser.textureLoader = textures;
      return { name: "textures_as_image_elements" };
    });
    try {
      const gltf = await loader.parseAsync(exactBuffer(data), "");
      const root = gltf.scene ?? gltf.scenes[0];
      if (!root) throw new ModelNotice("This glTF file has no scene to show.");
      return {
        root,
        clips: gltf.animations,
        format: modelFormatName(isGlb(bytes) ? "glb" : format),
      };
    } finally {
      // Loaded or failed, the pictures are decoded: their addresses aren't needed again.
      for (const url of this.blobUrls) URL.revokeObjectURL(url);
      this.blobUrls.clear();
    }
  }

  /** The files a .gltf names, read from beside it (the backend refuses what's out of scope). */
  private async readBeside(uris: string[], sizeSoFar: number): Promise<Map<string, Uint8Array>> {
    const dir = dirname(this.path);
    const out = new Map<string, Uint8Array>();
    let total = sizeSoFar;
    for (const uri of uris) {
      const relative = gltfUriToRelativePath(uri) ?? uri;
      const file = resolveInRoot(dir, relative);
      // Never from a local model to a network path (reading one makes Windows sign in there).
      if (isNetworkPath(file) && !isNetworkPath(dir))
        throw new ModelNotice(`This model points to "${relative}", which isn't a file beside it.`);
      try {
        total += (await fsIpc.stat(file)).size;
      } catch {
        throw new ModelNotice(
          `"${relative}", a file this model needs, can't be read. It belongs beside the model.`,
        );
      }
      this.checkSize(total, false);
      try {
        out.set(uri, await fsIpc.read(file));
      } catch (err) {
        throw new ModelNotice(
          `"${relative}", a file this model needs, can't be read: ${errorText(err)}`,
        );
      }
    }
    return out;
  }

  private async parseObj(kit: Kit, bytes: Uint8Array): Promise<Parsed> {
    const { THREE } = kit;
    const { OBJLoader } = await import("three/examples/jsm/loaders/OBJLoader.js");
    const root = new OBJLoader().parse(new TextDecoder().decode(bytes));
    const colors = await this.readMtl((root as { materialLibraries?: unknown }).materialLibraries);
    // The loader's materials are replaced: one per name, colored by the .mtl when there is one.
    const made = new Map<string, Three.Material>();
    const replace = (old: Three.Material, kind: "mesh" | "points" | "line"): Three.Material => {
      const vertexColors = old.vertexColors;
      const flat = "flatShading" in old && old.flatShading === true;
      const key = `${kind}|${old.name}|${vertexColors}|${flat}`;
      let next = made.get(key);
      if (!next) {
        const color = colors.get(old.name);
        if (kind === "mesh") {
          const material = this.surfaceMaterial(THREE, vertexColors, !color);
          material.flatShading = flat;
          if (color) {
            material.color.setRGB(color.r, color.g, color.b, THREE.SRGBColorSpace);
            material.opacity = color.opacity;
            material.transparent = color.opacity < 1;
          }
          next = material;
        } else if (kind === "points") next = this.pointsMaterial(THREE, vertexColors);
        else {
          const line = new THREE.LineBasicMaterial({ vertexColors });
          if (!vertexColors) line.color.copy(this.themeColors(THREE).model);
          next = line;
        }
        next.name = old.name;
        made.set(key, next);
      }
      old.dispose();
      return next;
    };
    root.traverse((object) => {
      const drawn = object as Three.Mesh | Three.Points | Three.LineSegments;
      if (!drawn.material) return;
      const kind = (drawn as Three.Mesh).isMesh
        ? "mesh"
        : (drawn as Three.Points).isPoints
          ? "points"
          : "line";
      drawn.material = Array.isArray(drawn.material)
        ? drawn.material.map((m) => replace(m, kind))
        : replace(drawn.material, kind);
    });
    return { root, clips: [], format: modelFormatName("obj") };
  }

  /** The colors of the .obj's material file, when it names one that's beside it and readable. */
  private async readMtl(libraries: unknown): Promise<ReturnType<typeof parseMtlColors>> {
    const name = Array.isArray(libraries) ? libraries.find((l) => typeof l === "string") : null;
    const relative = typeof name === "string" ? gltfUriToRelativePath(name) : null;
    if (!relative) return new Map();
    const dir = dirname(this.path);
    const file = resolveInRoot(dir, relative);
    if (isNetworkPath(file) && !isNetworkPath(dir)) return new Map();
    try {
      if ((await fsIpc.stat(file)).size > 4 * 1024 * 1024) return new Map();
      return parseMtlColors(new TextDecoder().decode(await fsIpc.read(file)));
    } catch {
      // No material file: the default material.
      return new Map();
    }
  }

  private async parseStl(kit: Kit, bytes: Uint8Array): Promise<Parsed> {
    const { THREE } = kit;
    const { STLLoader } = await import("three/examples/jsm/loaders/STLLoader.js");
    const geometry = new STLLoader().parse(exactBuffer(bytes)) as Three.BufferGeometry & {
      hasColors?: boolean;
      alpha?: number;
    };
    // An STL's stored normals are often zero or wrong; its facets' winding is what counts.
    geometry.computeVertexNormals();
    const colored = geometry.hasColors === true;
    const material = this.surfaceMaterial(THREE, colored, !colored);
    if (colored && typeof geometry.alpha === "number" && geometry.alpha < 1) {
      material.opacity = geometry.alpha;
      material.transparent = true;
    }
    const root = new THREE.Group();
    root.add(new THREE.Mesh(geometry, material));
    return { root, clips: [], format: modelFormatName("stl") };
  }

  private async parsePly(kit: Kit, bytes: Uint8Array): Promise<Parsed> {
    const { THREE } = kit;
    const { PLYLoader } = await import("three/examples/jsm/loaders/PLYLoader.js");
    const geometry = new PLYLoader().parse(exactBuffer(bytes));
    const colored = geometry.hasAttribute("color");
    const root = new THREE.Group();
    // No faces: a point cloud.
    if (geometry.index === null) {
      root.add(new THREE.Points(geometry, this.pointsMaterial(THREE, colored)));
    } else {
      if (!geometry.hasAttribute("normal")) geometry.computeVertexNormals();
      root.add(new THREE.Mesh(geometry, this.surfaceMaterial(THREE, colored, !colored)));
    }
    return { root, clips: [], format: modelFormatName("ply") };
  }

  /** The material of a file that has none: matte, lit from both sides (windings vary). */
  private surfaceMaterial(
    THREE: ThreeModule,
    vertexColors: boolean,
    themed: boolean,
  ): Three.MeshStandardMaterial {
    const material = new THREE.MeshStandardMaterial({
      roughness: 0.7,
      metalness: 0,
      side: THREE.DoubleSide,
      vertexColors,
    });
    if (themed) {
      material.color.copy(this.themeColors(THREE).model);
      this.themed.add(material);
    }
    return material;
  }

  private pointsMaterial(THREE: ThreeModule, vertexColors: boolean): Three.PointsMaterial {
    const material = new THREE.PointsMaterial({ size: 2, sizeAttenuation: false, vertexColors });
    if (!vertexColors) {
      material.color.copy(this.themeColors(THREE).model);
      this.themed.add(material);
    }
    return material;
  }

  // ---- The scene ----

  private show(kit: Kit, parsed: Parsed, bytes: number): void {
    const { THREE } = kit;
    this.kit = kit;
    this.disposeModel();
    parsed.root.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(parsed.root);
    const size = box.getSize(new THREE.Vector3());
    const radius = size.length() / 2;
    if (box.isEmpty() || !Number.isFinite(radius)) {
      this.disposeTree(parsed.root);
      this.showMessage("This file has no geometry to show.");
      return;
    }
    let triangles = 0;
    let vertices = 0;
    const materials = new Set<Three.Material>();
    parsed.root.traverse((object) => {
      const drawn = object as Three.Mesh;
      const position = drawn.geometry?.getAttribute?.("position");
      if (!position || !drawn.material) return;
      const copies = (object as Three.InstancedMesh).isInstancedMesh
        ? (object as Three.InstancedMesh).count
        : 1;
      vertices += position.count * copies;
      if (drawn.isMesh)
        triangles += Math.floor((drawn.geometry.index?.count ?? position.count) / 3) * copies;
      for (const m of Array.isArray(drawn.material) ? drawn.material : [drawn.material])
        materials.add(m);
    });

    if (!this.scene) this.buildScene(kit);
    const first = parsed.clips[0];
    let mixer: Three.AnimationMixer | null = null;
    if (first) {
      mixer = new THREE.AnimationMixer(parsed.root);
      mixer.clipAction(first).play();
      // The pose at the start, not the rest pose, while paused.
      mixer.update(0);
    }
    this.model = {
      ...parsed,
      bytes,
      triangles,
      vertices,
      materials: materials.size,
      mixer,
      center: box.getCenter(new THREE.Vector3()),
      // A single point still needs a distance to look from.
      radius: radius > 0 ? radius : 1,
      floor: box.min.y,
      extent: Math.max(size.x, size.z, size.y / 4),
    };
    this.scene?.add(parsed.root);
    this.playing = false;
    this.framed = false;
    this.buildGrid();
    if (this.wireframe) this.setWireframe(true);

    this.summary.textContent = summaryParts({
      format: parsed.format,
      triangles,
      vertices,
      materials: materials.size,
      animations: parsed.clips.length,
      bytes,
    }).join(" · ");
    this.playButton.hidden = !mixer;
    this.buttons.hidden = false;
    this.noticeListeners.clear();
    this.notice.hidden = true;
    this.stage.hidden = false;
    this.drawingFailed = false;
    this.setStatus("ready", null);
    this.syncButtons();
    if (this.visible) this.acquireSurface();
  }

  private buildScene(kit: Kit): void {
    const { THREE } = kit;
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(FIELD_OF_VIEW, 1, 0.1, 100);
    // A light that travels with the camera, from over the viewer's shoulder: shapes read from
    // every side. The environment (made in code, below) fills the rest softly.
    const key = new THREE.DirectionalLight();
    key.intensity = 1.6;
    key.position.set(0.6, 1, 0.8);
    key.target.position.set(0, 0, -1);
    camera.add(key, key.target);
    scene.add(camera);
    scene.environmentIntensity = 0.75;
    // The stage takes the pointer, so the canvas can be replaced without the controls noticing.
    const controls = new kit.OrbitControls(camera, this.stage);
    controls.enableDamping = true;
    controls.dampingFactor = 0.12;
    controls.zoomToCursor = true;
    controls.addEventListener("change", () => this.invalidate());
    this.scene = scene;
    this.camera = camera;
    this.controls = controls;
  }

  /** The theme's colors for the scene (borders are translucent: the grid blends text on the surface). */
  private themeColors(THREE: ThreeModule): {
    background: Three.Color;
    grid: Three.Color;
    axis: Three.Color;
    model: Three.Color;
  } {
    const { theme } = this.services;
    const bg = theme.color("--bg-surface") ?? { r: 128, g: 128, b: 128, a: 1 };
    const fg = theme.color("--fg-muted") ?? { r: 160, g: 160, b: 160, a: 1 };
    const mix = (amount: number) =>
      new THREE.Color().setRGB(
        blendChannel(bg.r, fg.r, amount) / 255,
        blendChannel(bg.g, fg.g, amount) / 255,
        blendChannel(bg.b, fg.b, amount) / 255,
        THREE.SRGBColorSpace,
      );
    return { background: mix(0), grid: mix(0.16), axis: mix(0.34), model: mix(0.85) };
  }

  private buildGrid(): void {
    const { kit, scene, model } = this;
    if (!kit || !scene) return;
    if (this.grid) {
      scene.remove(this.grid);
      this.grid.geometry.dispose();
      (this.grid.material as Three.Material).dispose();
      this.grid = null;
    }
    if (!model) return;
    const colors = this.themeColors(kit.THREE);
    const { size, divisions } = gridFor(model.extent);
    const grid = new kit.THREE.GridHelper(size, divisions, colors.axis, colors.grid);
    // The tokens' colors as they are, whatever the tone mapping does to lit surfaces.
    (grid.material as Three.Material).toneMapped = false;
    grid.position.set(model.center.x, model.floor, model.center.z);
    grid.visible = this.gridOn;
    scene.add(grid);
    this.grid = grid;
  }

  private applyTheme(): void {
    const { kit } = this;
    if (!kit) return;
    const colors = this.themeColors(kit.THREE);
    for (const material of this.themed) material.color.copy(colors.model);
    this.surface?.renderer.setClearColor(colors.background, 1);
    this.buildGrid();
    this.invalidate();
  }

  // ---- The canvas: only while shown ----

  private acquireSurface(): void {
    const { kit, scene, model } = this;
    if (this.surface || !kit || !scene || !model || !this.visible) return;
    const { THREE } = kit;
    const canvas = this.stage.ownerDocument.createElement("canvas");
    canvas.className = "model-canvas";
    let renderer: Three.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
    } catch {
      this.showMessage("3D graphics (WebGL) aren't available here, so the model can't be drawn.");
      this.drawingFailed = true;
      return;
    }
    renderer.toneMapping = THREE.NeutralToneMapping;
    renderer.setClearColor(this.themeColors(THREE).background, 1);
    // Soft, even light from a small room built in code (no picture files).
    const pmrem = new THREE.PMREMGenerator(renderer);
    const room = new kit.RoomEnvironment();
    const environment = pmrem.fromScene(room, 0.04);
    room.dispose();
    pmrem.dispose();
    scene.environment = environment.texture;

    const listeners = new DisposableStore();
    listeners.add(
      on(canvas, "webglcontextlost", () => {
        // Not ours (ours stops listening first): the driver or the system took it.
        this.releaseSurface();
        this.showMessage("The graphics context was lost.", {
          label: "Draw again",
          run: () => this.resume(),
        });
        this.drawingFailed = true;
      }),
    );
    this.stage.append(canvas);
    this.surface = { canvas, renderer, environment, listeners };
    this.resize();
  }

  /** Back from a message about drawing to the model. */
  private resume(): void {
    if (!this.model) return;
    this.drawingFailed = false;
    this.noticeListeners.clear();
    this.notice.hidden = true;
    this.stage.hidden = false;
    this.setStatus("ready", null);
    this.acquireSurface();
  }

  /**
   * Gives the WebGL context back. The model's data stays; its copies on the graphics card go
   * with the context, and `dispose` on each makes the renderer forget them (and stop listening).
   */
  private releaseSurface(): void {
    const surface = this.surface;
    if (!surface) return;
    this.surface = null;
    this.cancelFrame();
    surface.listeners.dispose();
    if (this.model) this.freeTree(this.model.root);
    this.grid?.geometry.dispose();
    (this.grid?.material as Three.Material | undefined)?.dispose();
    if (this.scene) this.scene.environment = null;
    surface.environment.dispose();
    surface.renderer.dispose();
    surface.renderer.forceContextLoss();
    surface.canvas.remove();
  }

  private resize(): void {
    const { surface, camera } = this;
    if (!surface || !camera) return;
    const width = this.stage.clientWidth;
    const height = this.stage.clientHeight;
    if (width === 0 || height === 0) return;
    const view = this.stage.ownerDocument.defaultView ?? window;
    surface.renderer.setPixelRatio(Math.min(MAX_PIXEL_RATIO, view.devicePixelRatio || 1));
    // The stylesheet sizes the canvas; only its pixels are set here.
    surface.renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    if (!this.framed) this.resetView();
    // At once: a resized canvas is blank until it's drawn.
    this.cancelFrame();
    this.draw(performance.now());
  }

  /** One frame soon; frames come only when something changed or an animation plays. */
  private invalidate(): void {
    if (!this.surface || this.frame !== 0) return;
    const view = this.stage.ownerDocument.defaultView ?? window;
    this.frame = view.requestAnimationFrame((now) => {
      this.frame = 0;
      this.draw(now);
    });
  }

  private cancelFrame(): void {
    if (this.frame === 0) return;
    (this.stage.ownerDocument.defaultView ?? window).cancelAnimationFrame(this.frame);
    this.frame = 0;
  }

  private draw(now: number): void {
    const { surface, scene, camera, model } = this;
    if (!surface || !scene || !camera || !model) return;
    if (this.playing && model.mixer) {
      // A long gap (the tab was hidden) isn't played back in one jump.
      const elapsed = this.lastTick === 0 ? 0 : Math.min(0.1, (now - this.lastTick) / 1000);
      this.lastTick = now;
      model.mixer.update(elapsed);
    }
    // While a drag eases out this reports a change, which asks for the next frame.
    this.controls?.update();
    surface.renderer.render(scene, camera);
    if (this.playing) this.invalidate();
  }

  // ---- Freeing ----

  /** Every geometry, material and texture under `root`, once each. */
  private forEachResource(
    root: Three.Object3D,
    each: (resource: Three.BufferGeometry | Three.Material | Three.Texture) => void,
  ): void {
    const seen = new Set<object>();
    const visit = (resource: Three.BufferGeometry | Three.Material | Three.Texture) => {
      if (seen.has(resource)) return;
      seen.add(resource);
      each(resource);
    };
    root.traverse((object) => {
      const drawn = object as Three.Mesh;
      if (drawn.geometry) visit(drawn.geometry);
      if (!drawn.material) return;
      for (const material of Array.isArray(drawn.material) ? drawn.material : [drawn.material]) {
        for (const value of Object.values(material as unknown as Record<string, unknown>))
          if ((value as Three.Texture | null)?.isTexture) visit(value as Three.Texture);
        visit(material);
      }
    });
  }

  /**
   * Frees what the renderer holds for `root` (the data itself stays usable: a later renderer
   * uploads it again), and the bone textures of skinned meshes, which are made again on demand.
   */
  private freeTree(root: Three.Object3D): void {
    this.forEachResource(root, (resource) => resource.dispose());
    root.traverse((object) => (object as Three.SkinnedMesh).skeleton?.dispose());
  }

  private disposeTree(root: Three.Object3D): void {
    this.freeTree(root);
    this.forEachResource(root, (resource) => {
      this.themed.delete(resource as Three.MeshStandardMaterial);
    });
  }

  private disposeModel(): void {
    const model = this.model;
    if (!model) return;
    this.model = null;
    this.playing = false;
    model.mixer?.stopAllAction();
    model.mixer?.uncacheRoot(model.root);
    this.scene?.remove(model.root);
    this.disposeTree(model.root);
  }

  // ---- The row above, and messages ----

  private button(name: Parameters<typeof icon>[0], label: string, run: () => void): HTMLElement {
    const button = h("button", { class: "icon-button", type: "button" }, icon(name));
    setTooltip(button, label);
    this.store.add(on(button, "click", run));
    return button;
  }

  private syncButtons(): void {
    const toggle = (button: HTMLElement, pressed: boolean) => {
      button.classList.toggle("is-active", pressed);
      button.setAttribute("aria-pressed", String(pressed));
    };
    toggle(this.wireButton, this.wireframe);
    toggle(this.gridButton, this.gridOn);
    this.playButton.replaceChildren(icon(this.playing ? "pause" : "play"));
    setTooltip(this.playButton, this.playing ? "Pause animation" : "Play animation");
    this.changed.fire();
  }

  private setStatus(status: ModelViewInfo["status"], message: string | null): void {
    this.status = status;
    this.message = message;
    this.changed.fire();
  }

  /** A plain message in place of the model. */
  private showMessage(text: string, action?: { label: string; run: () => void }): void {
    this.releaseSurface();
    this.noticeListeners.clear();
    const state = h("div", { class: "empty-state" }, h("div", { class: "empty-state-text" }, text));
    if (action) {
      const button = h(
        "button",
        { class: "button button-secondary", type: "button" },
        action.label,
      );
      this.noticeListeners.add(on(button, "click", action.run));
      state.append(h("div", { class: "empty-state-actions" }, button));
    }
    this.notice.replaceChildren(state);
    this.notice.hidden = false;
    this.stage.hidden = true;
    this.drawingFailed = false;
    if (!this.model) {
      this.summary.textContent = modelFormatName(modelFormatOf(this.path) ?? "glb");
      this.buttons.hidden = true;
    }
    this.setStatus("message", text);
  }

  // ---- The dock ----

  /** Coming back to the tab draws again, and picks up a file that changed meanwhile. */
  override onShow(): void {
    super.onShow();
    if (this.drawingFailed) this.resume();
    else if (this.status === "ready") this.acquireSurface();
    void this.reloadIfChanged();
  }

  private async reloadIfChanged(): Promise<void> {
    if (this.status === "loading" || this.mtime < 0) return;
    const token = this.loadToken;
    try {
      const stat = await fsIpc.stat(this.path);
      if (token !== this.loadToken || this.store.isDisposed || stat.mtimeMs === this.mtime) return;
      await this.load();
    } catch {
      // Gone or unreadable: what's shown stays.
    }
  }

  /** Hidden: no frames, and no WebGL context held. */
  override onHide(): void {
    super.onHide();
    this.releaseSurface();
  }

  /** Another window has its own frame clock and pixel ratio: the canvas is made there. */
  onWindowChanged(): void {
    this.releaseSurface();
    if (this.controls) {
      this.controls.disconnect();
      this.controls.connect(this.stage);
    }
    if (this.visible && this.status === "ready") this.acquireSurface();
  }
}

export function modelViewerDescriptors(services: WorkbenchServices): DockViewDescriptor[] {
  return [
    fileDescriptor(
      "modelView",
      (name) => name,
      (path) => new ModelView(path, services),
    ),
  ];
}
