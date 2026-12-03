/**
 * Step tables: a precomputed shortcut for the walk-up in Cursor.resolve().
 *
 * One step of the walk-up looks at a node (the child) under some order and asks whether the
 * child's class for that order is inherited by its parent. The answer depends only on
 *   (child's partition, parent's child mask, child's octant, order)
 * and is either "new here: the voxel is rank r among the child's new classes" or "inherited:
 * continue at the parent with order o'". A step row holds that answer for all 48 orders:
 *   row[order] = 0x80 | r  (stop)   or   o'  (go up)
 *
 * Every parent-to-child link of the tree gets the id of its row. Rows repeat a lot (different
 * subtrees share partitions and masks), so they are deduplicated. The table is built when a model
 * is loaded, not stored in the file. It also keeps, per link, the number of new voxels of the
 * earlier siblings and the child's segment offset (where its segment starts relative to the
 * parent's), so a resolve touches no record fields.
 *
 * Links: below a record of height ≥ 2 (child: a record, or a height-1 node at height 2), and below
 * a height-1 node (child: a leaf; its row depends only on the parent's mask and the octant).
 */
import { POPCOUNT_8, childRank } from "./bits.ts";
import { PartitionCache, type LdoModel } from "./decoder.ts";
import {
  ORDERS_ENTERING_CHILD_HIGH,
  ORDERS_ENTERING_CHILD_LOW,
  lowestOrder,
  orderSetHas,
} from "./orderSet.ts";
import { ORDER_COUNT } from "./orders.ts";
import { LEAF_PARTITION, heightOnePartition, type OrderPartition } from "./partition.ts";

export const STEP_STOP = 0x80;

/** The step row of a child with `partition` under a parent with `parentMask`, at `octant`. */
export function stepRow(partition: OrderPartition, parentMask: number, octant: number): Uint8Array {
  const row = new Uint8Array(ORDER_COUNT);
  const entering = parentMask * 8 + octant;
  for (let order = 0; order < ORDER_COUNT; order++) {
    const classIndex = partition.classOfOrder[order];
    const low = partition.classOrdersLow[classIndex] & ORDERS_ENTERING_CHILD_LOW[entering];
    const high = partition.classOrdersHigh[classIndex] & ORDERS_ENTERING_CHILD_HIGH[entering];
    if (low | high) row[order] = orderSetHas(low, high, order) ? order : lowestOrder(low, high);
    else row[order] = STEP_STOP | partition.newClassRank(classIndex, parentMask, octant);
  }
  return row;
}

export class StepTable {
  /** rows[row * 48 + order], see the top of the file. */
  readonly rows: Uint8Array;
  readonly rowCount: number;
  /** Row id of each link below a height-1 node: leafRowOf[mask * 8 + octant]. */
  readonly leafRowOf = new Int32Array(256 * 8);
  /** Row id and earlier siblings' new voxels of each link below a record, at linkBase(record) + octant. */
  readonly rowOfLink: Int32Array;
  readonly newBeforeLink: Int32Array;
  /** Child segment start − parent segment start (links to records of height ≥ 2 only). */
  readonly segmentOffsetLink: Float64Array;
  readonly recordCount: number;
  readonly buildMilliseconds: number;
  /** Record byte offset → record number (−1: none); records are numbered depth first. */
  private readonly recordNumber: Int32Array;

  constructor(readonly model: LdoModel) {
    const start = performance.now();
    const records = model.records;
    const partitions = new PartitionCache(model, 1);
    const rowData: number[] = [];
    const rowIdByContent = new Map<string, number>();
    const rowIdByKey = new Map<string, number>();
    const partitionIds = new Map<string, number>();
    const rowFor = (partition: OrderPartition, parentMask: number, octant: number): number => {
      let partitionId = partitionIds.get(partition.classOfOrder.join(","));
      if (partitionId === undefined) {
        partitionId = partitionIds.size;
        partitionIds.set(partition.classOfOrder.join(","), partitionId);
      }
      const key = `${partitionId}/${parentMask}/${octant}`;
      const known = rowIdByKey.get(key);
      if (known !== undefined) return known;
      const row = stepRow(partition, parentMask, octant);
      const content = row.join(",");
      let id = rowIdByContent.get(content);
      if (id === undefined) {
        id = rowIdByContent.size;
        rowIdByContent.set(content, id);
        for (const entry of row) rowData.push(entry);
      }
      rowIdByKey.set(key, id);
      return id;
    };

    // Links below height-1 nodes: one row per (mask, octant) that has a leaf.
    this.leafRowOf.fill(-1);
    for (let mask = 1; mask < 256; mask++)
      for (let octant = 0; octant < 8; octant++)
        if ((mask >> octant) & 1) this.leafRowOf[mask * 8 + octant] = rowFor(LEAF_PARTITION, mask, octant);

    // Links below records, numbering the records as they are met.
    this.recordNumber = new Int32Array(records.structure.length).fill(-1);
    const links: { record: number; octant: number; row: number; newBefore: number; segmentOffset: number }[] =
      [];
    let recordCount = 0;
    const visit = (offset: number, height: number): void => {
      if (this.recordNumber[offset] >= 0) return;
      const number = recordCount++;
      this.recordNumber[offset] = number;
      const mask = records.childMask(offset);
      const childCount = POPCOUNT_8[mask];
      let newBefore = 0;
      // Children's segments follow this node's block of new voxels, in octant order.
      let segmentOffset = 0;
      for (let rank = 0; rank < childCount; rank++) segmentOffset += records.childNewCount(offset, rank);
      for (let octant = 0; octant < 8; octant++) {
        if (!((mask >> octant) & 1)) continue;
        const rank = childRank(mask, octant);
        // The row is computed before visiting the child: the cache hands out a shared object.
        if (height === 2) {
          const partition = heightOnePartition(records.inlineChildMask(offset, childCount, rank));
          links.push({
            record: number,
            octant,
            row: rowFor(partition, mask, octant),
            newBefore,
            segmentOffset: 0,
          });
        } else {
          const child = records.childRecord(offset, childCount, rank);
          const row = rowFor(partitions.get(child, height - 1), mask, octant);
          links.push({ record: number, octant, row, newBefore, segmentOffset });
          segmentOffset += records.voxelsInside(child);
          visit(child, height - 1);
        }
        newBefore += records.childNewCount(offset, rank);
      }
    };
    visit(model.header.rootRecordOffset, model.maxDepth);
    this.recordCount = recordCount;
    this.rowOfLink = new Int32Array(recordCount * 8).fill(-1);
    this.newBeforeLink = new Int32Array(recordCount * 8);
    this.segmentOffsetLink = new Float64Array(recordCount * 8);
    for (const link of links) {
      this.rowOfLink[link.record * 8 + link.octant] = link.row;
      this.newBeforeLink[link.record * 8 + link.octant] = link.newBefore;
      this.segmentOffsetLink[link.record * 8 + link.octant] = link.segmentOffset;
    }
    this.rows = Uint8Array.from(rowData);
    this.rowCount = this.rows.length / ORDER_COUNT;
    this.buildMilliseconds = performance.now() - start;
  }

  /** Index of the first of a record's 8 links in rowOfLink / newBeforeLink. */
  linkBase(recordOffset: number): number {
    return this.recordNumber[recordOffset] * 8;
  }

  /** Bytes the table adds at run time: the rows plus a row id and a count per link slot. */
  get byteLength(): number {
    return (
      this.rows.byteLength +
      this.rowOfLink.byteLength +
      this.newBeforeLink.byteLength +
      this.segmentOffsetLink.byteLength
    );
  }
}

const tables = new WeakMap<LdoModel, StepTable>();

/** The step table of a model, built on first use and shared by every renderer. */
export function stepTableFor(model: LdoModel): StepTable {
  let table = tables.get(model);
  if (!table) tables.set(model, (table = new StepTable(model)));
  return table;
}
