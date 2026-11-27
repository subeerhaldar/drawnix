import { withImage, withText } from '@plait/common';
import {
  ListRender,
  PlaitBoard,
  PlaitPointerType,
  RectangleClient,
  createPointerEvent,
  getSelectedElements,
  toHostPointFromViewBoxPoint,
  toScreenPointFromHostPoint,
  withBoard,
  withHistory,
  withMoving,
  withOptions,
  withSelection,
} from '@plait/core';
import { MindElement, PlaitMind, getRectangleByNode, withMind } from '@plait/mind';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setupDrawnixTestingBoard } from '../../testing';
import { withReact } from '../../../react-board/src/plugins/with-react';
import { withMindExtend } from './with-mind-extend';
import type { OffsetMindElement } from './with-mind-free-drag';

const createMindData = (): PlaitMind => ({
  id: 'mind-root',
  type: 'mind',
  layout: 'right' as PlaitMind['layout'],
  points: [[200, 200]],
  width: 90,
  height: 36,
  data: {
    topic: { children: [{ text: 'Central Topic' }] },
  },
  children: [
    {
      id: 'child-1',
      type: 'mind_child',
      width: 70,
      height: 28,
      data: {
        topic: { children: [{ text: 'Child 1' }] },
      },
      children: [
        {
          id: 'grandchild-1',
          type: 'mind_child',
          width: 80,
          height: 28,
          data: {
            topic: { children: [{ text: 'Grandchild 1' }] },
          },
          children: [],
        },
      ],
    },
    {
      id: 'child-2',
      type: 'mind_child',
      width: 70,
      height: 28,
      data: {
        topic: { children: [{ text: 'Child 2' }] },
      },
      children: [],
    },
  ],
});

const toScreenPoint = (board: PlaitBoard, viewBoxPoint: [number, number]): [number, number] => {
  const hostPoint = toHostPointFromViewBoxPoint(board, viewBoxPoint);
  return toScreenPointFromHostPoint(board, hostPoint);
};

const setupMindTestingBoard = (mind: PlaitMind = createMindData()) => {
  const fixture = setupDrawnixTestingBoard(
    [
      withOptions,
      withText,
      withImage,
      withReact,
      withBoard,
      withSelection,
      withMoving,
      withHistory,
      withMind,
      withMindExtend,
    ],
    [mind],
    {
      pointer: PlaitPointerType.selection,
      withRoughSVG: true,
    }
  );
  const board = fixture.board;
  const listRender = new ListRender(board);
  listRender.initialize(board.children, {
    board,
    parent: board,
    parentG: PlaitBoard.getElementHost(board),
  });
  const { onChange } = board;
  board.onChange = () => {
    listRender.update(board.children, {
      board,
      parent: board,
      parentG: PlaitBoard.getElementHost(board),
    });
    onChange();
  };

  return {
    fixture,
    board,
    cleanup: () => {
      listRender.destroy();
      fixture.destroy();
    },
  };
};

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

const dragElement = async (
  board: PlaitBoard,
  fromViewBox: [number, number],
  toViewBox: [number, number]
) => {
  const [fromX, fromY] = toScreenPoint(board, fromViewBox);
  const [toX, toY] = toScreenPoint(board, toViewBox);

  board.pointerDown(
    createPointerEvent('pointerdown', fromX, fromY, undefined, undefined, { view: null })
  );
  board.pointerMove(
    createPointerEvent('pointermove', toX, toY, undefined, undefined, { view: null })
  );
  board.pointerUp(createPointerEvent('pointerup', toX, toY, undefined, undefined, { view: null }));
  board.globalPointerUp(
    createPointerEvent('pointerup', toX, toY, undefined, undefined, { view: null })
  );
  await flush();
};

describe('withMindFreeDrag', () => {
  let teardown: (() => void) | undefined;

  beforeEach(() => {
    if (typeof globalThis.SVGForeignObjectElement === 'undefined') {
      (
        globalThis as unknown as { SVGForeignObjectElement: typeof SVGElement }
      ).SVGForeignObjectElement = SVGElement;
    }
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      font: '',
      measureText: (text: string) => ({ width: text.length * 8 }),
    } as unknown as CanvasRenderingContext2D);
  });

  afterEach(async () => {
    await flush();
    teardown?.();
    teardown = undefined;
    vi.restoreAllMocks();
  });

  it('moves an attached child node and its subtree anywhere on the canvas while staying attached', async () => {
    const { board, cleanup } = setupMindTestingBoard();
    teardown = cleanup;

    const rootBefore = board.children[0] as PlaitMind;
    const child1Before = rootBefore.children[0];
    const grandchildBefore = child1Before.children[0];
    const child1RectBefore = getRectangleByNode(MindElement.getNode(child1Before));
    const grandchildRectBefore = getRectangleByNode(MindElement.getNode(grandchildBefore));

    const startPoint = RectangleClient.getCenterPoint(child1RectBefore);
    const delta: [number, number] = [140, -90];
    const endPoint: [number, number] = [startPoint[0] + delta[0], startPoint[1] + delta[1]];

    await dragElement(board, startPoint, endPoint);

    expect(board.children).toHaveLength(1);
    const rootAfter = board.children[0] as PlaitMind;
    const child1After = rootAfter.children[0] as OffsetMindElement;
    const grandchildAfter = child1After.children[0];

    expect(child1After.id).toBe('child-1');
    expect(child1After.manualOffset).toEqual(delta);

    const child1RectAfter = getRectangleByNode(MindElement.getNode(child1After));
    const grandchildRectAfter = getRectangleByNode(MindElement.getNode(grandchildAfter));
    expect(child1RectAfter.x).toBeCloseTo(child1RectBefore.x + delta[0]);
    expect(child1RectAfter.y).toBeCloseTo(child1RectBefore.y + delta[1]);
    expect(grandchildRectAfter.x).toBeCloseTo(grandchildRectBefore.x + delta[0]);
    expect(grandchildRectAfter.y).toBeCloseTo(grandchildRectBefore.y + delta[1]);
  });

  it('accumulates manualOffset across consecutive free drags and restores on undo', async () => {
    const { board, cleanup } = setupMindTestingBoard();
    teardown = cleanup;

    const root = board.children[0] as PlaitMind;
    const child2Rect1 = getRectangleByNode(MindElement.getNode(root.children[1]));
    const center1 = RectangleClient.getCenterPoint(child2Rect1);

    await dragElement(board, center1, [center1[0] + 60, center1[1] + 40]);

    const child2AfterFirst = (board.children[0] as PlaitMind).children[1] as OffsetMindElement;
    expect(child2AfterFirst.manualOffset).toEqual([60, 40]);

    const child2Rect2 = getRectangleByNode(MindElement.getNode(child2AfterFirst));
    const center2 = RectangleClient.getCenterPoint(child2Rect2);
    await dragElement(board, center2, [center2[0] - 20, center2[1] + 30]);

    const child2AfterSecond = (board.children[0] as PlaitMind).children[1] as OffsetMindElement;
    expect(child2AfterSecond.manualOffset).toEqual([40, 70]);

    board.undo();
    await flush();
    const child2AfterUndo = (board.children[0] as PlaitMind).children[1] as OffsetMindElement;
    expect(child2AfterUndo.manualOffset).toEqual([60, 40]);
  });

  it('clears manualOffset when reparenting onto another node', async () => {
    const { board, cleanup } = setupMindTestingBoard();
    teardown = cleanup;

    const root = board.children[0] as PlaitMind;
    const child1Rect = getRectangleByNode(MindElement.getNode(root.children[0]));
    const child1Center = RectangleClient.getCenterPoint(child1Rect);

    // First drag child-1 onto empty canvas space
    await dragElement(board, child1Center, [child1Center[0] + 120, child1Center[1] - 100]);
    const movedChild1 = (board.children[0] as PlaitMind).children[0] as OffsetMindElement;
    expect(movedChild1.manualOffset).toEqual([120, -100]);

    // Then drag child-1 onto child-2 to reparent it
    const movedChild1Center = RectangleClient.getCenterPoint(
      getRectangleByNode(MindElement.getNode(movedChild1))
    );
    const child2Rect = getRectangleByNode(
      MindElement.getNode((board.children[0] as PlaitMind).children[1])
    );
    const child2DropCenter: [number, number] = [
      child2Rect.x + child2Rect.width * 0.75,
      child2Rect.y + child2Rect.height / 2,
    ];

    await dragElement(board, movedChild1Center, child2DropCenter);

    const rootAfterReparent = board.children[0] as PlaitMind;
    expect(rootAfterReparent.children).toHaveLength(1);
    const newChild2 = rootAfterReparent.children[0];
    expect(newChild2.id).toBe('child-2');
    expect(newChild2.children).toHaveLength(1);
    const reparentedChild1 = newChild2.children[0] as OffsetMindElement;
    expect(reparentedChild1.id).toBe('child-1');
    expect(reparentedChild1.manualOffset).toBeUndefined();
  });

  it('keeps selection on the dragged child node after dropping on empty canvas', async () => {
    const { board, cleanup } = setupMindTestingBoard();
    teardown = cleanup;

    const root = board.children[0] as PlaitMind;
    const child1Center = RectangleClient.getCenterPoint(
      getRectangleByNode(MindElement.getNode(root.children[0]))
    );

    await dragElement(board, child1Center, [child1Center[0] + 80, child1Center[1] + 80]);

    const selected = getSelectedElements(board);
    expect(selected).toHaveLength(1);
    expect(selected[0].id).toBe('child-1');
  });
});
