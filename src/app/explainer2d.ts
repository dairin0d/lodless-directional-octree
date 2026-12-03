/**
 * The 2D explainer: the LODless idea on a 16×16 quadtree, where there are only 8 orders
 * (4 nearest corners × 2 axis priorities) and everything fits on screen.
 *
 * Left: the leaves, colored, with their storage depth; the nodes of the chosen level outlined,
 * each one's first leaf (for the current order) ringed in white. Click a cell to add or remove a
 * leaf; click outside the grid to move the viewer (which picks the order).
 * Right: what each node of that level shows (its first leaf's color), and for the node under the
 * mouse, its partition: which orders reach which leaf, and which of those leaves are stored here.
 * "Pick a node" mode: click a node, then step through finding where its first leaf is stored
 * (the walk up the tree that the decoder does), ending at the leaf's place in the voxel stream,
 * which is drawn as a strip below.
 * Uses the reference definitions (core/reference.ts) directly.
 */
import {
  OrderSystem,
  firstLeaf,
  forEachNode,
  isLeaf,
  resolveChain,
  storageDepths,
  voxelStream,
  type ChainStep,
  type ReferenceNode,
  type StreamEntry,
} from "../core/reference.ts";
import { seededRandom } from "../core/random.ts";
import { seededPalette } from "./palette.ts";

const GRID_DEPTH = 4;
const GRID_SIZE = 1 << GRID_DEPTH;
const CELL = 26;
const MARGIN = 56;
const CANVAS_SIZE = GRID_SIZE * CELL + 2 * MARGIN;

export class Explainer2D {
  readonly element: HTMLElement;
  private readonly system = new OrderSystem(2);
  private readonly canvas: HTMLCanvasElement;
  private readonly previewCanvas: HTMLCanvasElement;
  private readonly details: HTMLElement;
  private readonly orderSelect: HTMLSelectElement;
  private readonly levelInput: HTMLInputElement;
  private readonly prefixCheckbox: HTMLInputElement;
  private readonly leaves = new Map<number, string>();
  private order = 0;
  private viewDirection = [-1, -0.45];
  private level = 2;
  private hovered: { x: number; y: number } | null = null;
  private tree: ReferenceNode | null = null;
  private depthOfLeaf = new Map<number, number>();
  private stream: StreamEntry[] = [];
  private readonly streamCanvas: HTMLCanvasElement;
  private readonly pickCheckbox: HTMLInputElement;
  /** The walk being stepped through, and how far. */
  private walk: ChainStep[] | null = null;
  private walkStep = 0;

  constructor() {
    this.element = document.createElement("div");
    this.element.className = "explainer2d";
    this.element.innerHTML = `
      <div class="explainer-main"><canvas width="${CANVAS_SIZE}" height="${CANVAS_SIZE}"></canvas></div>
      <div class="explainer-side">
        <h2>LODless in 2D</h2>
        <p>A quadtree has 8 front-to-back orders. A node at most a pixel in size shows the first leaf its order meets,
        so it has at most 8 possible colors. Each leaf is stored once, at the shallowest depth where it is some node's first leaf
        (the number in each cell).</p>
        <div class="explainer-controls">
          <label>Order <select></select></label>
          <label>Level <input type="range" min="0" max="${GRID_DEPTH}" step="1"> <span class="level-value"></span></label>
          <label><input type="checkbox" class="prefix" checked> dim leaves outside the level's prefix</label>
          <label><input type="checkbox" class="pick"> pick a node (instead of editing leaves)</label>
          <span><button data-action="random">Random</button> <button data-action="blob">Blobs</button> <button data-action="clear">Clear</button>
            · walk <button data-step="-1">◀</button> <button data-step="1">▶</button></span>
        </div>
        <p class="hint">Click a cell to add or remove a leaf, or with "pick a node", to choose a node of the level and step
        through where its first leaf is stored. Click around the grid to move the viewer.</p>
        <canvas class="preview" width="${GRID_SIZE * 12}" height="${GRID_SIZE * 12}"></canvas>
        <p class="hint">Voxel stream: the order the leaves are stored in (taller bar = stored higher up).</p>
        <canvas class="stream" width="456" height="64"></canvas>
        <div class="explainer-details"></div>
      </div>`;
    this.canvas = this.element.querySelector(".explainer-main canvas")!;
    this.previewCanvas = this.element.querySelector("canvas.preview")!;
    this.details = this.element.querySelector(".explainer-details")!;
    this.orderSelect = this.element.querySelector("select")!;
    this.levelInput = this.element.querySelector("input[type=range]")!;
    this.prefixCheckbox = this.element.querySelector("input.prefix")!;
    this.pickCheckbox = this.element.querySelector("input.pick")!;
    this.streamCanvas = this.element.querySelector("canvas.stream")!;

    for (let order = 0; order < this.system.orderCount; order++)
      this.orderSelect.add(new Option(this.describeOrder(order), String(order)));
    this.orderSelect.addEventListener("input", () => {
      this.order = Number(this.orderSelect.value);
      this.viewDirection = this.directionForOrder(this.order);
      this.restartWalk();
    });
    this.levelInput.value = String(this.level);
    this.levelInput.addEventListener("input", () => {
      this.level = Number(this.levelInput.value);
      this.walk = null;
      this.draw();
      this.drawDetails();
    });
    this.prefixCheckbox.addEventListener("input", () => this.draw());
    this.element.querySelectorAll("button[data-action]").forEach((button) =>
      button.addEventListener("click", () => {
        const action = (button as HTMLElement).dataset.action;
        this.leaves.clear();
        if (action === "random") this.fillRandom(0.35, Math.random);
        if (action === "blob") this.fillBlobs(Math.random);
        this.rebuild();
      }),
    );
    this.element
      .querySelectorAll("button[data-step]")
      .forEach((button) =>
        button.addEventListener("click", () => this.stepWalk(Number((button as HTMLElement).dataset.step))),
      );
    this.canvas.addEventListener("click", (event) => this.onClick(event));
    this.canvas.addEventListener("mousemove", (event) => {
      if (this.walk) return; // keep the picked node while stepping through its walk
      this.hovered = this.cellAt(event);
      this.drawDetails();
      this.draw();
    });
    this.fillBlobs(seededRandom(7));
    this.order = this.system.orderForViewDirection(this.viewDirection);
    this.orderSelect.value = String(this.order);
    this.rebuild();
  }

  // ---------------------------------------------------------------- scripting (presentation captures)

  /** Deterministic leaves: blobs from a seed. */
  loadBlobs(seed: number): void {
    this.leaves.clear();
    this.fillBlobs(seededRandom(seed));
    this.rebuild();
  }

  setView(order: number, level: number, dimPrefix = true): void {
    this.order = order;
    this.viewDirection = this.directionForOrder(order);
    this.orderSelect.value = String(order);
    this.level = level;
    this.levelInput.value = String(level);
    this.prefixCheckbox.checked = dimPrefix;
    this.walk = null;
    this.draw();
    this.drawDetails();
  }

  /** Starts a walk from the node of the current level containing cell (x, y), at step `step`. */
  pickNode(x: number, y: number, step = 0): void {
    this.pickCheckbox.checked = true;
    this.hovered = { x, y };
    this.startWalk(x, y);
    this.stepWalk(step);
  }

  stepWalk(delta: number): void {
    if (!this.walk) return;
    this.walkStep = Math.max(0, Math.min(this.walk.length - 1, this.walkStep + delta));
    this.draw();
    this.drawDetails();
  }

  /** The path (quadrants from the root) to the node of the current level containing cell (x, y). */
  private pathTo(x: number, y: number): number[] {
    const path: number[] = [];
    for (let depth = 0; depth < this.level; depth++) {
      const half = 1 << (GRID_DEPTH - depth - 1);
      path.push((x & half ? 1 : 0) | (y & half ? 2 : 0));
    }
    return path;
  }

  private startWalk(x: number, y: number): void {
    this.walk = null;
    this.walkStep = 0;
    if (!this.tree) return;
    try {
      this.walk = resolveChain(this.system, this.tree, this.pathTo(x, y), this.order);
    } catch {
      this.walk = null; // an empty node
    }
  }

  private restartWalk(): void {
    if (this.walk && this.hovered) this.startWalk(this.hovered.x, this.hovered.y);
    this.draw();
    this.drawDetails();
  }

  private describeOrder(order: number): string {
    const corner = this.system.nearestCorner(order);
    const sign = (axis: number) => ((corner >> axis) & 1 ? "+" : "−");
    const slowest = "xy"[this.system.axisPriority(order)[0]];
    return `#${order}: nearest ${sign(0)}x ${sign(1)}y, ${slowest} slowest`;
  }

  /** A view direction that selects `order`: signs from the corner, the slowest axis most head-on. */
  private directionForOrder(order: number): number[] {
    const corner = this.system.nearestCorner(order);
    const slowest = this.system.axisPriority(order)[0];
    return [0, 1].map((axis) => ((corner >> axis) & 1 ? 1 : -1) * (axis === slowest ? 1 : 0.45));
  }

  private fillRandom(density: number, random: () => number): void {
    const palette = seededPalette(random() * 1e9);
    for (let y = 0; y < GRID_SIZE; y++)
      for (let x = 0; x < GRID_SIZE; x++)
        if (random() < density) this.leaves.set(x + GRID_SIZE * y, palette());
  }

  private fillBlobs(random: () => number): void {
    const palette = seededPalette(random() * 1e9);
    for (let blob = 0; blob < 4; blob++) {
      const [centerX, centerY, radius] = [random() * GRID_SIZE, random() * GRID_SIZE, 1.5 + random() * 3.5];
      const color = palette();
      for (let y = 0; y < GRID_SIZE; y++)
        for (let x = 0; x < GRID_SIZE; x++)
          if (Math.hypot(x + 0.5 - centerX, y + 0.5 - centerY) < radius)
            this.leaves.set(x + GRID_SIZE * y, color);
    }
    if (!this.leaves.size) this.leaves.set(0, palette());
  }

  /** Rebuilds the quadtree from the cells and recomputes storage depths. */
  private rebuild(): void {
    const build = (depth: number, x: number, y: number): ReferenceNode | null => {
      if (depth === GRID_DEPTH)
        return this.leaves.has(x + GRID_SIZE * y) ? { leafId: x + GRID_SIZE * y } : null;
      const half = 1 << (GRID_DEPTH - depth - 1);
      const children = [0, 1, 2, 3].map((quadrant) =>
        build(depth + 1, x + (quadrant & 1) * half, y + ((quadrant >> 1) & 1) * half),
      );
      return children.some(Boolean) ? { children } : null;
    };
    this.tree = build(0, 0, 0);
    this.depthOfLeaf = this.tree ? storageDepths(this.system, this.tree, GRID_DEPTH) : new Map();
    this.stream = this.tree ? voxelStream(this.system, this.tree) : [];
    this.walk = null;
    this.draw();
    this.drawDetails();
  }

  private toCanvas(x: number, y: number): [number, number] {
    return [MARGIN + x * CELL, MARGIN + (GRID_SIZE - y) * CELL];
  }

  private cellAt(event: MouseEvent): { x: number; y: number } | null {
    const bounds = this.canvas.getBoundingClientRect();
    const scale = CANVAS_SIZE / bounds.width;
    const x = Math.floor(((event.clientX - bounds.left) * scale - MARGIN) / CELL);
    const y = GRID_SIZE - 1 - Math.floor(((event.clientY - bounds.top) * scale - MARGIN) / CELL);
    return x >= 0 && y >= 0 && x < GRID_SIZE && y < GRID_SIZE ? { x, y } : null;
  }

  private onClick(event: MouseEvent): void {
    const cell = this.cellAt(event);
    if (cell && this.pickCheckbox.checked) {
      this.hovered = cell;
      this.startWalk(cell.x, cell.y);
      this.draw();
      this.drawDetails();
      return;
    }
    if (cell) {
      const key = cell.x + GRID_SIZE * cell.y;
      if (this.leaves.has(key)) this.leaves.delete(key);
      else this.leaves.set(key, seededPalette(key * 7919)());
      this.rebuild();
      return;
    }
    // Outside the grid: the viewer moves there; the order follows from the direction.
    const bounds = this.canvas.getBoundingClientRect();
    const scale = CANVAS_SIZE / bounds.width;
    const center = CANVAS_SIZE / 2;
    this.viewDirection = [
      (event.clientX - bounds.left) * scale - center,
      center - (event.clientY - bounds.top) * scale,
    ];
    this.order = this.system.orderForViewDirection(this.viewDirection);
    this.orderSelect.value = String(this.order);
    this.restartWalk();
  }

  /** Nodes of the current level: position (in cells) and node. */
  private levelNodes(): { node: ReferenceNode; position: number[] }[] {
    const nodes: { node: ReferenceNode; position: number[] }[] = [];
    if (this.tree)
      forEachNode(
        this.system,
        this.tree,
        GRID_DEPTH,
        (node, depth, position) => depth === this.level && nodes.push({ node, position }),
      );
    return nodes;
  }

  draw(): void {
    const context = this.canvas.getContext("2d")!;
    context.fillStyle = "#12151a";
    context.fillRect(0, 0, CANVAS_SIZE, CANVAS_SIZE);
    const levelSpan = 1 << (GRID_DEPTH - this.level);
    this.element.querySelector(".level-value")!.textContent =
      `${this.level} (nodes of ${levelSpan}×${levelSpan})`;

    // Leaves, with storage depth; dimmed if outside the prefix of this level.
    context.font = "11px ui-monospace, monospace";
    context.textAlign = "center";
    context.textBaseline = "middle";
    for (let y = 0; y < GRID_SIZE; y++)
      for (let x = 0; x < GRID_SIZE; x++) {
        const [left, top] = this.toCanvas(x, y + 1);
        const color = this.leaves.get(x + GRID_SIZE * y);
        context.fillStyle = color ?? "#1c2028";
        const storageDepth = this.depthOfLeaf.get(x + GRID_SIZE * y) ?? 0;
        context.globalAlpha = color && this.prefixCheckbox.checked && storageDepth > this.level ? 0.22 : 1;
        context.fillRect(left + 1, top + 1, CELL - 2, CELL - 2);
        context.globalAlpha = 1;
        if (color) {
          context.fillStyle = "rgba(0,0,0,0.6)";
          context.fillText(String(storageDepth), left + CELL / 2, top + CELL / 2);
        }
      }

    // Node outlines at the level, first leaves ringed.
    const nodes = this.levelNodes();
    for (const { node, position } of nodes) {
      const [left, top] = this.toCanvas(position[0], position[1] + levelSpan);
      const isHovered =
        this.hovered &&
        Math.floor(this.hovered.x / levelSpan) * levelSpan === position[0] &&
        Math.floor(this.hovered.y / levelSpan) * levelSpan === position[1];
      context.strokeStyle = isHovered ? "#ffd23f" : "rgba(255,255,255,0.45)";
      context.lineWidth = isHovered ? 3 : 1.5;
      context.strokeRect(left, top, levelSpan * CELL, levelSpan * CELL);
      const leaf = firstLeaf(this.system, node, this.order);
      const [leafLeft, leafTop] = this.toCanvas(leaf % GRID_SIZE, Math.floor(leaf / GRID_SIZE) + 1);
      context.strokeStyle = "#ffffff";
      context.lineWidth = 2.5;
      context.beginPath();
      context.arc(leafLeft + CELL / 2, leafTop + CELL / 2, CELL / 2 - 3, 0, Math.PI * 2);
      context.stroke();
    }

    // The viewer, outside the grid, looking at its center.
    const length = Math.hypot(this.viewDirection[0], this.viewDirection[1]) || 1;
    const [unitX, unitY] = [this.viewDirection[0] / length, this.viewDirection[1] / length];
    const reach = CANVAS_SIZE / 2 - 18;
    const scaleToEdge = reach / Math.max(Math.abs(unitX), Math.abs(unitY));
    const eyeX = CANVAS_SIZE / 2 + unitX * scaleToEdge;
    const eyeY = CANVAS_SIZE / 2 - unitY * scaleToEdge;
    context.fillStyle = "#ffd23f";
    context.beginPath();
    context.arc(eyeX, eyeY, 9, 0, Math.PI * 2);
    context.fill();
    context.strokeStyle = "#ffd23f";
    context.lineWidth = 2;
    context.beginPath();
    context.moveTo(eyeX - unitX * 12, eyeY + unitY * 12);
    context.lineTo(eyeX - unitX * 40, eyeY + unitY * 40);
    context.stroke();

    // The walk: the node of the current step in yellow, its leaf ringed in yellow.
    if (this.walk) {
      const step = this.walk[this.walkStep];
      const span = 1 << (GRID_DEPTH - step.depth);
      const corner = [0, 0];
      step.path.forEach((quadrant, depth) => {
        const half = 1 << (GRID_DEPTH - depth - 1);
        corner[0] += (quadrant & 1) * half;
        corner[1] += ((quadrant >> 1) & 1) * half;
      });
      const [left, top] = this.toCanvas(corner[0], corner[1] + span);
      context.strokeStyle = "#ffd23f";
      context.lineWidth = 4;
      context.setLineDash([10, 6]);
      context.strokeRect(left - 2, top - 2, span * CELL + 4, span * CELL + 4);
      context.setLineDash([]);
      const [leafLeft, leafTop] = this.toCanvas(step.leaf % GRID_SIZE, Math.floor(step.leaf / GRID_SIZE) + 1);
      context.beginPath();
      context.arc(leafLeft + CELL / 2, leafTop + CELL / 2, CELL / 2 - 2, 0, Math.PI * 2);
      context.stroke();
    }

    this.drawPreview(nodes, levelSpan);
    this.drawStream();
  }

  /** The voxel stream as a strip of cells, with gaps between blocks stored by different nodes. */
  private drawStream(): void {
    const context = this.streamCanvas.getContext("2d")!;
    const { width, height } = this.streamCanvas;
    context.fillStyle = "#12151a";
    context.fillRect(0, 0, width, height);
    if (!this.stream.length) return;
    const owner = (index: number) => this.stream[index].ownerPath.join();
    const gaps = this.stream.filter((_, index) => index > 0 && owner(index) !== owner(index - 1)).length;
    const cell = Math.max(2, Math.min(14, (width - gaps * 2) / this.stream.length));
    const finalLeaf =
      this.walk && this.walkStep === this.walk.length - 1 ? this.walk[this.walkStep].leaf : -1;
    let x = 0;
    this.stream.forEach((entry, index) => {
      if (index > 0 && owner(index) !== owner(index - 1)) x += 2;
      const barHeight = 14 + ((GRID_DEPTH - entry.storageDepth) / GRID_DEPTH) * (height - 22);
      context.fillStyle = this.leaves.get(entry.leaf) ?? "#888";
      context.fillRect(x, height - barHeight, Math.max(1, cell - 1), barHeight);
      if (entry.leaf === finalLeaf) {
        context.strokeStyle = "#ffd23f";
        context.lineWidth = 2;
        context.strokeRect(x - 1, 1, cell + 1, height - 2);
      }
      x += cell;
    });
  }

  /** What each node of the level shows: its first leaf's color. */
  private drawPreview(nodes: { node: ReferenceNode; position: number[] }[], levelSpan: number): void {
    const context = this.previewCanvas.getContext("2d")!;
    const cell = this.previewCanvas.width / GRID_SIZE;
    context.fillStyle = "#1c2028";
    context.fillRect(0, 0, this.previewCanvas.width, this.previewCanvas.height);
    for (const { node, position } of nodes) {
      const leaf = firstLeaf(this.system, node, this.order);
      context.fillStyle = this.leaves.get(leaf) ?? "#000";
      context.fillRect(
        position[0] * cell,
        (GRID_SIZE - position[1] - levelSpan) * cell,
        levelSpan * cell,
        levelSpan * cell,
      );
    }
  }

  /** Partition of the node under the mouse at the current level. */
  private drawDetails(): void {
    if (this.walk) return this.drawWalkDetails();
    if (!this.hovered || !this.tree) {
      this.details.innerHTML = `<p>Order ${this.describeOrder(this.order)}. Hover over a node to see its partition.</p>`;
      return;
    }
    const levelSpan = 1 << (GRID_DEPTH - this.level);
    const target = [
      Math.floor(this.hovered.x / levelSpan) * levelSpan,
      Math.floor(this.hovered.y / levelSpan) * levelSpan,
    ];
    // Walk down to the node, remembering its parent and which quadrant of the parent it is.
    let node: ReferenceNode | null = this.tree;
    let parent: { children: (ReferenceNode | null)[] } | null = null;
    let quadrantInParent = 0;
    for (let depth = 0; depth < this.level && node && !isLeaf(node); depth++) {
      const half = 1 << (GRID_DEPTH - depth - 1);
      quadrantInParent = (target[0] & half ? 1 : 0) | (target[1] & half ? 2 : 0);
      parent = node;
      node = node.children[quadrantInParent];
    }
    if (!node) {
      this.details.innerHTML = `<p>Empty node at (${target.join(", ")}).</p>`;
      return;
    }
    const classes = new Map<number, number[]>();
    for (let order = 0; order < this.system.orderCount; order++) {
      const leaf = firstLeaf(this.system, node, order);
      classes.set(leaf, [...(classes.get(leaf) ?? []), order]);
    }
    // A class is inherited when one of its orders enters this node first at the parent.
    const siblings = parent?.children;
    const enteredFirst = (order: number) =>
      siblings !== undefined &&
      this.system.childVisitOrder(order).find((quadrant) => siblings[quadrant]) === quadrantInParent;
    const rows = [...classes].map(([leaf, orders], classIndex) => {
      const inherited = orders.some(enteredFirst);
      const status =
        this.level === 0
          ? "stored at the root"
          : inherited
            ? "inherited: also the parent's first leaf"
            : `new here: stored at depth ${this.level}`;
      const swatch = `<span class="swatch" style="background:${this.leaves.get(leaf)}"></span>`;
      return `<tr><td>${classIndex}</td><td>${orders.map((order) => `#${order}`).join(" ")}</td><td>${swatch}(${leaf % GRID_SIZE}, ${Math.floor(leaf / GRID_SIZE)})</td><td>${status}</td></tr>`;
    });
    this.details.innerHTML =
      `<p>Node at (${target.join(", ")}), ${levelSpan}×${levelSpan}: ${classes.size} class${classes.size === 1 ? "" : "es"}.</p>` +
      `<table><tr><th>class</th><th>orders</th><th>first leaf</th><th></th></tr>${rows.join("")}</table>`;
  }

  /** The current step of the walk, in words. */
  private drawWalkDetails(): void {
    const walk = this.walk!;
    const step = walk[this.walkStep];
    const span = 1 << (GRID_DEPTH - step.depth);
    const where = step.depth === this.level ? "the picked node" : `its ancestor at depth ${step.depth}`;
    const leaf = `(${step.leaf % GRID_SIZE}, ${Math.floor(step.leaf / GRID_SIZE)})`;
    const switched = this.walkStep > 0 && walk[this.walkStep - 1].order !== step.order;
    const lines = [
      `<p><b>Step ${this.walkStep + 1} of ${walk.length}</b>: ${where}, ${span}×${span}.</p>`,
      `<p>${switched ? `Continuing with order #${step.order}, which` : `Order #${step.order}`} reaches leaf ${leaf}, as do orders ${step.classOrders.map((order) => `#${order}`).join(" ")}: that is its class.</p>`,
    ];
    if (step.inherited)
      lines.push(
        "<p>One of those orders visits this node first at its parent, so the parent's first leaf is the same leaf: go up.</p>",
      );
    else if (step.depth === 0)
      lines.push(
        "<p>This is the root: the leaf is one of the root's classes, stored at the very start of the stream.</p>",
      );
    else {
      const index = this.stream.findIndex((entry) => entry.leaf === step.leaf);
      lines.push(
        `<p>None of those orders visits this node first at its parent, so the leaf's chain ends here: storage depth ${step.depth}. ` +
          `It is stored in the parent's block of new classes, entry ${index} of the stream (outlined below).</p>`,
      );
    }
    this.details.innerHTML = lines.join("");
  }
}
