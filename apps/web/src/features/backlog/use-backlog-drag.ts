import {
  useEffect,
  useRef,
  useState,
  type PointerEvent,
  type RefObject,
} from "react";
import {
  createSharedTableDragPointerSession,
  getSharedTableDragTargetIndex,
  getSharedTableDropOrder,
  setSharedTableDragDocumentState,
  SHARED_TABLE_DRAG_CLICK_SUPPRESSION_MS,
  type SharedTableDragPointerSession,
} from "@/lib/table-drag";

export interface BacklogDropTarget {
  key: string;
  itemIds: string[];
  /**
   * A target every lane can drop on, such as the sidebar's Settle zone. It
   * holds no rows, so the list makes no room for it.
   */
  anyLane?: boolean;
}

/** Whether a drag that started in `originKey`'s lane can drop on the target. */
function isInLane(target: BacklogDropTarget, originKey: string) {
  return target.anyLane || target.key.split("/")[0] === originKey.split("/")[0];
}

/**
 * Whether the dragged item moves among `itemId` in the custom order, such as
 * an item of its priority level. The dragged item is its own peer when it can
 * move at all. A callback that ignores `draggedId` makes every item it
 * accepts a peer of every other.
 */
export type BacklogReorderPeer = (itemId: string, draggedId: string) => boolean;

/**
 * A drag needs either another destination in its lane or a peer to move
 * among. A target `accepts` refuses is no destination.
 */
export function canDragBacklogItem(
  targets: readonly BacklogDropTarget[],
  canReorder: BacklogReorderPeer,
  itemId: string,
  originKey: string,
  accepts: (itemId: string, targetKey: string) => boolean = () => true,
) {
  return targets.some(
    (target) =>
      isInLane(target, originKey) &&
      (target.key !== originKey
        ? accepts(itemId, target.key)
        : canReorder(itemId, itemId) &&
          target.itemIds.includes(itemId) &&
          target.itemIds.some(
            (peerId) => peerId !== itemId && canReorder(peerId, itemId),
          )),
  );
}

/**
 * The dragged item's peers in the target, in their new order, or null when
 * the drop changes nothing. Only the peers before `index` count, so a drop
 * beyond the first or last peer, such as past the edge of a priority level,
 * lands at that edge.
 */
export function getBacklogDropOrder(
  itemIds: string[],
  itemId: string,
  index: number,
  sameGroup: boolean,
  canReorder: BacklogReorderPeer,
) {
  const isPeer = (id: string) => canReorder(id, itemId);
  if (!isPeer(itemId)) return null;
  const others = itemIds.filter((id) => id !== itemId);
  const targetIndex = others.slice(0, index).filter(isPeer).length;
  const peers = itemIds.filter(isPeer);
  if (sameGroup)
    return getSharedTableDropOrder(peers, peers.indexOf(itemId), targetIndex);
  const order = peers.filter((id) => id !== itemId);
  order.splice(targetIndex, 0, itemId);
  return order;
}
/**
 * Where rows that never move, such as subitems under Custom ordering, sit
 * after a drop. The sidebar shows them below their parent, so they follow
 * the peer above them. The Backlog page keeps each in its own slot while the
 * peers trade theirs.
 */
export type BacklogFixedRows = "follow-peer" | "keep-slot";

/**
 * Where the dragged item would land, for a drop line: before the peer that
 * would follow it, or after the last peer. Undefined when the drop changes
 * nothing or the target has no peer. With `follow-peer`, rows that never
 * move and sit right below the last peer stay above the line. With
 * `keep-slot`, a move within its group marks the slot the item takes.
 */
export function getBacklogDropMark(
  drag: Pick<Drag, "itemId" | "originKey" | "targetKey" | "index"> | null,
  targets: readonly BacklogDropTarget[],
  canReorder: BacklogReorderPeer,
  fixedRows: BacklogFixedRows = "follow-peer",
): { itemId: string; edge: "before" | "after" } | undefined {
  const target = targets.find((candidate) => candidate.key === drag?.targetKey);
  if (!drag || !target) return undefined;
  const order = getBacklogDropOrder(
    target.itemIds,
    drag.itemId,
    drag.index,
    drag.originKey === drag.targetKey,
    canReorder,
  );
  if (!order) return undefined;
  const landed = order.indexOf(drag.itemId);
  const rows = target.itemIds;
  if (fixedRows === "keep-slot" && drag.originKey === drag.targetKey) {
    // The peers' rows are the slots, in order, and the item takes the one
    // at its new place. The line sits on that slot's far side from where
    // the item comes.
    const slots = rows.flatMap((id, row) => (order.includes(id) ? [row] : []));
    const slot = slots[landed]!;
    return {
      itemId: rows[slot]!,
      edge: slot > rows.indexOf(drag.itemId) ? "after" : "before",
    };
  }
  const next = order[landed + 1];
  if (next) return { itemId: next, edge: "before" };
  const last = order[landed - 1];
  if (!last) return undefined;
  const lastRow = rows.indexOf(last);
  const nextMovable = rows.findIndex(
    (id, row) => row > lastRow && canReorder(id, id),
  );
  return {
    itemId: rows[(nextMovable === -1 ? rows.length : nextMovable) - 1]!,
    edge: "after",
  };
}

/**
 * The rows the target `targetKey` shows after a drop that gives the dragged
 * item's peers there the order `order`, the dragged item at its landing place.
 * The list answers from its own ordering, since only it knows where rows that
 * never move, such as subitems under Custom ordering, sit after the drop.
 */
export type BacklogDropRows = (
  targetKey: string,
  order: string[],
) => readonly string[];

/**
 * How far the rows of the drag's lane move, in rows, up when negative, so the
 * list reads as it would after the drop, as `landRows` gives it: the dragged
 * row's slot closes and a gap opens where it would land. `targets` holds the
 * move of each target's own header, such as the sidebar's level label above
 * its rows. Rows and headers that stay, and the dragged row, are left out, so
 * nothing moves while the drop would change nothing.
 */
export function getBacklogDragShifts(
  drag: Pick<Drag, "itemId" | "originKey" | "targetKey" | "index"> | null,
  targets: readonly BacklogDropTarget[],
  canReorder: BacklogReorderPeer,
  landRows: BacklogDropRows,
): { rows: Map<string, number>; targets: Map<string, number> } {
  const shifts = { rows: new Map<string, number>(), targets: new Map() };
  const target = targets.find((candidate) => candidate.key === drag?.targetKey);
  const order =
    drag &&
    target &&
    !target.anyLane &&
    getBacklogDropOrder(
      target.itemIds,
      drag.itemId,
      drag.index,
      drag.originKey === drag.targetKey,
      canReorder,
    );
  if (!drag || !target || !order) return shifts;
  const dropRows = landRows(target.key, order);

  const lane = drag.originKey.split("/")[0];
  const before = new Map<string, number>();
  const after = new Map<string, number>();
  let rowsBefore = 0;
  let rowsAfter = 0;
  for (const { key, itemIds } of targets) {
    if (key.split("/")[0] !== lane) continue;
    if (rowsAfter !== rowsBefore)
      shifts.targets.set(key, rowsAfter - rowsBefore);
    const landed =
      key === drag.targetKey
        ? dropRows
        : itemIds.filter((id) => id !== drag.itemId);
    itemIds.forEach((id, row) => before.set(id, rowsBefore + row));
    landed.forEach((id, row) => after.set(id, rowsAfter + row));
    rowsBefore += itemIds.length;
    rowsAfter += landed.length;
  }
  for (const [id, row] of before) {
    const shift = (after.get(id) ?? row) - row;
    if (id !== drag.itemId && shift !== 0) shifts.rows.set(id, shift);
  }
  return shifts;
}

/** Where a drop target shows on screen, for the pointer to hit. */
export interface BacklogTargetBox {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

function contains(
  box: BacklogTargetBox | undefined,
  point: { x: number; y: number },
): box is BacklogTargetBox {
  return Boolean(
    box &&
    point.x >= box.left &&
    point.x <= box.right &&
    point.y >= box.top &&
    point.y <= box.bottom,
  );
}

/**
 * The target under `point` for a drag from `originKey`'s lane, each target
 * where it shows. A target every lane drops on, such as the sidebar's Settle
 * zone, sits outside the lanes and takes the pointer first. The lane's
 * targets take it only inside `viewport`, the scroll area they show in, so
 * rows scrolled out of view never cover what lies past it.
 *
 * A lane target's top moves `offset` pixels with its own header, as a sidebar
 * level's label moves with the gap, and its bottom with the next target's.
 * So the pointer on a moved header hits that header's target, and the room a
 * gap opens belongs to the target it opened in. Targets that don't move keep
 * their layout box.
 */
export function findBacklogDropTarget(
  targets: readonly BacklogDropTarget[],
  originKey: string,
  point: { x: number; y: number },
  boxOf: (targetKey: string) => BacklogTargetBox | undefined,
  offset: (targetKey: string) => number,
  viewport?: BacklogTargetBox,
): BacklogDropTarget | undefined {
  const zone = targets.find(
    (target) => target.anyLane && contains(boxOf(target.key), point),
  );
  if (zone) return zone;
  if (viewport && !contains(viewport, point)) return undefined;
  const lane = targets.filter(
    (target) =>
      !target.anyLane && target.key.split("/")[0] === originKey.split("/")[0],
  );
  return lane.find((target, at) => {
    const box = boxOf(target.key);
    if (!box) return false;
    const next = lane[at + 1];
    return contains(
      {
        left: box.left,
        right: box.right,
        top: box.top + offset(target.key),
        bottom: box.bottom + (next ? offset(next.key) : 0),
      },
      point,
    );
  });
}

interface Drag {
  itemId: string;
  originKey: string;
  targetKey: string | null;
  index: number;
  x: number;
  y: number;
  /** The pressed row's left edge, for an overlay that moves up and down only. */
  originLeft: number;
  width: number;
  height: number;
  offsetX: number;
  offsetY: number;
}
export function useBacklogDrag({
  targets,
  canReorder,
  disabled,
  accepts = () => true,
  holdOrigin = false,
  targetShift = () => 0,
  viewport,
  onDrop,
}: {
  targets: BacklogDropTarget[];
  canReorder: BacklogReorderPeer;
  disabled: boolean;
  /**
   * Whether the item can drop on the target, such as a level an item can't
   * take. A refused target is no target: it shows no drop place and a drop
   * there does nothing.
   */
  accepts?: (itemId: string, targetKey: string) => boolean;
  /**
   * Keeps the origin as the drop place until the pointer moves half a row
   * from the press, for a list that changes its layout when a drag starts,
   * such as the sidebar's level labels. The rows move under a still pointer
   * then, and a drop without a real move must change nothing.
   */
  holdOrigin?: boolean;
  /**
   * How many rows of the dragged row's height a target shows away from its
   * place in the layout, down when positive, such as a sidebar level whose
   * label moves with the gap. The pointer hits each target where it shows,
   * so the target it highlights is the one under the pointer.
   */
  targetShift?: (targetKey: string) => number;
  /**
   * The scroll area the lanes show in, such as the sidebar's list. Their
   * targets take the pointer only inside it, so a long list's rows scrolled
   * out of view never cover the Settle zone below it.
   */
  viewport?: RefObject<HTMLElement | null>;
  /** `shiftKey` tells whether Shift was held at the release. */
  onDrop: (
    itemId: string,
    targetKey: string,
    order: string[] | null,
    release: { shiftKey: boolean },
  ) => void;
}) {
  const [drag, setDrag] = useState<Drag | null>(null);
  const current = useRef<Drag | null>(null);
  const session = useRef<SharedTableDragPointerSession | null>(null);
  const suppress = useRef(0);
  const rowRefs = useRef(new Map<string, HTMLElement>());
  const groupRefs = useRef(new Map<string, HTMLElement>());
  const live = useRef({ targets, canReorder, accepts, targetShift, onDrop });
  live.current = { targets, canReorder, accepts, targetShift, onDrop };
  function reset() {
    session.current?.dispose();
    session.current = null;
    current.current = null;
    setDrag(null);
    setSharedTableDragDocumentState(false, "backlog-drag-active");
  }
  useEffect(
    () => () => {
      session.current?.dispose();
      setSharedTableDragDocumentState(false, "backlog-drag-active");
    },
    [],
  );
  const targetIdentity = targets
    .map((t) => `${t.key}:${t.itemIds.join(",")}`)
    .join("|");
  useEffect(() => {
    if (current.current) reset();
  }, [disabled, canReorder, targetIdentity]);
  function pointerDown(
    itemId: string,
    originKey: string,
    event: PointerEvent<HTMLElement>,
  ) {
    if (
      disabled ||
      !canDragBacklogItem(
        live.current.targets,
        live.current.canReorder,
        itemId,
        originKey,
        live.current.accepts,
      ) ||
      event.button !== 0 ||
      // Ctrl or Cmd click opens the item's source instead.
      event.ctrlKey ||
      event.metaKey ||
      !(event.target instanceof Element) ||
      !event.currentTarget.contains(event.target) ||
      event.target.closest('button,input,a,textarea,select,[role="menu"]')
    )
      return;
    session.current?.dispose();
    const element = event.currentTarget;
    const rect = element.getBoundingClientRect();
    element.setPointerCapture(event.pointerId);
    const start = {
      itemId,
      originKey,
      targetKey: originKey,
      index:
        live.current.targets
          .find((t) => t.key === originKey)
          ?.itemIds.indexOf(itemId) ?? 0,
      x: event.clientX,
      y: event.clientY,
      originLeft: rect.left,
      width: rect.width,
      height: rect.height,
      offsetX: event.clientX - rect.left,
      offsetY: event.clientY - rect.top,
    };
    const move = (x: number, y: number) => {
      const d = current.current;
      if (!d) return;
      if (holdOrigin && Math.abs(y - start.y) < start.height / 2) {
        const held = { ...d, x, y, targetKey: originKey, index: start.index };
        current.current = held;
        setDrag(held);
        return;
      }
      const under = findBacklogDropTarget(
        live.current.targets,
        originKey,
        { x, y },
        (key) => groupRefs.current.get(key)?.getBoundingClientRect(),
        (key) => live.current.targetShift(key) * start.height,
        viewport?.current?.getBoundingClientRect(),
      );
      const hit =
        under && live.current.accepts(itemId, under.key) ? under : undefined;
      const ids = hit?.itemIds ?? [];
      const next = {
        ...d,
        x,
        y,
        targetKey: hit?.key ?? null,
        index: getSharedTableDragTargetIndex(ids, itemId, y, rowRefs.current),
      };
      current.current = next;
      setDrag(next);
    };
    session.current = createSharedTableDragPointerSession({
      captureTarget: element,
      pointerId: event.pointerId,
      pointerType: event.pointerType,
      originX: event.clientX,
      originY: event.clientY,
      isDragging: () => current.current !== null,
      onStart: (p) => {
        current.current = start;
        setSharedTableDragDocumentState(true, "backlog-drag-active");
        move(p.clientX, p.clientY);
      },
      onMove: (p) => move(p.clientX, p.clientY),
      onEnd: (commit, release) => {
        const d = current.current;
        suppress.current =
          performance.now() + SHARED_TABLE_DRAG_CLICK_SUPPRESSION_MS;
        reset();
        if (!commit || !d?.targetKey) return;
        const target = live.current.targets.find((t) => t.key === d.targetKey);
        if (!target) return;
        const order = getBacklogDropOrder(
          target.itemIds,
          itemId,
          d.index,
          d.originKey === d.targetKey,
          live.current.canReorder,
        );
        if (d.originKey !== d.targetKey || order)
          live.current.onDrop(itemId, d.targetKey, order, {
            shiftKey: release?.shiftKey ?? false,
          });
      },
      onPressEnd: (cancelled) => {
        if (cancelled)
          suppress.current =
            performance.now() + SHARED_TABLE_DRAG_CLICK_SUPPRESSION_MS;
        session.current = null;
      },
    });
  }
  return {
    drag,
    rowRefs,
    groupRefs,
    pointerDown,
    canDrag: (itemId: string, originKey: string) =>
      !disabled &&
      canDragBacklogItem(targets, canReorder, itemId, originKey, accepts),
    clickAllowed: () => performance.now() > suppress.current,
  };
}
