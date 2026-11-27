import { isResizing } from '@plait/common';
import {
  PlaitBoard,
  PlaitElement,
  PlaitNode,
  PlaitPluginElementContext,
  PlaitPointerType,
  Point,
  Transforms,
  deleteTemporaryElements,
  depthFirstRecursion,
  distanceBetweenPointAndPoint,
  getHitElementByPoint,
  getSelectedElements,
  isDragging,
  isMainPointer,
  isMovingElements,
  toHostPoint,
  toViewBoxPoint,
} from '@plait/core';
import { AbstractNode } from '@plait/layouts';
import {
  DetectResult,
  MIND_ELEMENT_TO_NODE,
  MindElement,
  MindNode,
  PlaitMind,
  PlaitMindComponent,
  detectDropTarget,
  getFirstLevelElement,
  getOverallAbstracts,
} from '@plait/mind';

const DRAG_MOVE_BUFFER = 5;

export type OffsetMindElement = MindElement & {
  manualOffset?: Point;
};

type MindDropTarget = {
  target: MindElement;
  detectResult: DetectResult;
} | null;

const applyManualOffsetsToNode = (node: MindNode, parentDx: number, parentDy: number) => {
  const origin = node.origin as OffsetMindElement;
  const [dx, dy] = origin.manualOffset ?? [0, 0];
  const totalDx = parentDx + dx;
  const totalDy = parentDy + dy;

  if (totalDx !== 0 || totalDy !== 0) {
    node.x += totalDx;
    node.y += totalDy;
    MIND_ELEMENT_TO_NODE.set(node.origin, node);
  }

  node.children?.forEach((child) => {
    applyManualOffsetsToNode(child, totalDx, totalDy);
  });
};

/**
 * Extends PlaitMindComponent to apply persisted `manualOffset` shifts after
 * automatic tree layout, keeping child branch links and subtrees intact.
 */
export class FreeDragPlaitMindComponent extends PlaitMindComponent {
  override updateMindNodeLocation(element: PlaitMind) {
    super.updateMindNodeLocation(element);
    this.root?.children?.forEach((child) => {
      applyManualOffsetsToNode(child, 0, 0);
    });
  }
}

const findMindElementsByIds = (board: PlaitBoard, ids: Set<string>): MindElement[] => {
  const matched: MindElement[] = [];
  depthFirstRecursion(board, (node) => {
    const candidate = node as PlaitBoard | PlaitElement;
    if (
      !PlaitBoard.isBoard(candidate) &&
      MindElement.isMindElement(board, candidate) &&
      ids.has(candidate.id)
    ) {
      matched.push(candidate);
    }
  });
  return matched;
};

/**
 * Allows dragging attached mind map child nodes anywhere on the canvas while
 * preserving their branch line to their parent when dropped outside another node.
 */
export const withMindFreeDrag = (board: PlaitBoard) => {
  const { drawElement, pointerDown, pointerMove, globalPointerUp } = board;

  let dragElements: MindElement[] = [];
  let correspondingElements: MindElement[] = [];
  let startPoint: Point | null = null;
  let endPoint: Point | null = null;
  let dropTarget: MindDropTarget = null;
  let hasDragged = false;

  const resetDragState = () => {
    dragElements = [];
    correspondingElements = [];
    startPoint = null;
    endPoint = null;
    dropTarget = null;
    hasDragged = false;
  };

  board.drawElement = (context: PlaitPluginElementContext) => {
    if (PlaitMind.isMind(context.element)) {
      return FreeDragPlaitMindComponent;
    }
    return drawElement(context);
  };

  board.pointerDown = (event: PointerEvent) => {
    resetDragState();
    if (
      !PlaitBoard.isReadonly(board) &&
      !PlaitBoard.hasBeenTextEditing(board) &&
      PlaitBoard.isPointer(board, PlaitPointerType.selection) &&
      isMainPointer(event) &&
      !isResizing(board)
    ) {
      const point = toViewBoxPoint(board, toHostPoint(board, event.x, event.y));
      const hitElement = getHitElementByPoint(board, point);
      if (
        hitElement &&
        MindElement.isMindElement(board, hitElement) &&
        !PlaitMind.isMind(hitElement) &&
        !AbstractNode.isAbstract(hitElement)
      ) {
        const selectedElements = getSelectedElements(board);
        const targetElements = selectedElements.filter(
          (element) =>
            MindElement.isMindElement(board, element) &&
            !PlaitMind.isMind(element) &&
            !AbstractNode.isAbstract(element)
        ) as MindElement[];
        const isMultipleSelection =
          selectedElements.length > 0 && selectedElements.includes(hitElement);
        dragElements = isMultipleSelection ? targetElements : [hitElement];
        correspondingElements = getOverallAbstracts(board, dragElements);
        startPoint = point;
        endPoint = point;
      }
    }
    pointerDown(event);
  };

  board.pointerMove = (event: PointerEvent) => {
    pointerMove(event);
    if (
      !PlaitBoard.isReadonly(board) &&
      dragElements.length > 0 &&
      startPoint &&
      isDragging(board) &&
      !isMovingElements(board) &&
      !isResizing(board)
    ) {
      const currentPoint = toViewBoxPoint(board, toHostPoint(board, event.x, event.y));
      const distance = distanceBetweenPointAndPoint(
        startPoint[0],
        startPoint[1],
        currentPoint[0],
        currentPoint[1]
      );
      if (distance < DRAG_MOVE_BUFFER) {
        return;
      }
      hasDragged = true;
      endPoint = currentPoint;
      dropTarget = detectDropTarget(board, currentPoint, dropTarget, [
        ...dragElements,
        ...correspondingElements,
      ]) as MindDropTarget;
    }
  };

  board.globalPointerUp = (event: PointerEvent) => {
    const activeDrag =
      hasDragged && isDragging(board) && !isMovingElements(board) && !isResizing(board);
    const elementsToHandle = activeDrag ? getFirstLevelElement(dragElements) : [];
    const currentDropTarget = dropTarget;
    const deltaX = endPoint && startPoint ? endPoint[0] - startPoint[0] : 0;
    const deltaY = endPoint && startPoint ? endPoint[1] - startPoint[1] : 0;

    resetDragState();
    globalPointerUp(event);

    if (!activeDrag || elementsToHandle.length === 0) {
      return;
    }

    if (!currentDropTarget && (deltaX !== 0 || deltaY !== 0)) {
      const targets = elementsToHandle.map((element) => ({
        element,
        path: PlaitBoard.findPath(board, element),
      }));
      const updatedElements: MindElement[] = [];
      targets.forEach(({ element, path }) => {
        const [prevDx, prevDy] = (element as OffsetMindElement).manualOffset ?? [0, 0];
        Transforms.setNode(
          board,
          { manualOffset: [prevDx + deltaX, prevDy + deltaY] } as Partial<OffsetMindElement>,
          path
        );
        updatedElements.push(PlaitNode.get(board, path) as MindElement);
      });
      if (updatedElements.length > 0) {
        deleteTemporaryElements(board);
        Transforms.addSelectionWithTemporaryElements(board, updatedElements);
      }
      return;
    }

    if (currentDropTarget) {
      const movedIds = new Set(elementsToHandle.map((element) => element.id));
      const movedTargets = findMindElementsByIds(board, movedIds)
        .filter((element) => Boolean((element as OffsetMindElement).manualOffset))
        .map((element) => ({
          path: PlaitBoard.findPath(board, element),
        }));
      movedTargets.forEach(({ path }) => {
        Transforms.setNode(board, { manualOffset: undefined } as Partial<OffsetMindElement>, path);
      });
      if (movedTargets.length > 0) {
        const refreshedElements = findMindElementsByIds(board, movedIds);
        deleteTemporaryElements(board);
        Transforms.addSelectionWithTemporaryElements(board, refreshedElements);
      }
    }
  };

  return board;
};
