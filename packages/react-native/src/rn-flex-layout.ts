/**
 * Shared React Native Yoga Flexbox layout refinement used by both `FabricBridge`
 * and `rn-runner.ts` on top of `@openpeach/core` `computeLayout`.
 */
import type { LayoutNode, Rect } from '../../core/src/scene.ts';

/** Yoga's size bounds: max applies first, then min. */
function clampSize(size: number, min: number | undefined, max: number | undefined): number {
  const capped = typeof max === 'number' ? Math.min(size, max) : size;
  return typeof min === 'number' ? Math.max(capped, min) : capped;
}

/** Parses React Native / Yoga `aspectRatio` (width / height) from a positive number or `"w/h"` string. */
function parseAspectRatio(value: unknown): number | undefined {
  if (typeof value === 'number') {
    return Number.isFinite(value) && value > 0 ? value : undefined;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return undefined;
    if (trimmed.includes('/')) {
      const parts = trimmed.split('/');
      if (parts.length !== 2) return undefined;
      const num = Number(parts[0]?.trim());
      const den = Number(parts[1]?.trim());
      if (Number.isFinite(num) && Number.isFinite(den) && num > 0 && den > 0) {
        return num / den;
      }
      return undefined;
    }
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
  }
  return undefined;
}

function shiftSubtree(node: LayoutNode, dx: number, dy: number): void {
  if (dx === 0 && dy === 0) return;
  node.modelRect = {
    ...node.modelRect,
    x: Math.round((node.modelRect.x + dx) * 100) / 100,
    y: Math.round((node.modelRect.y + dy) * 100) / 100,
  };
  node.presentationRect = { ...node.modelRect };
  for (const child of node.children) {
    shiftSubtree(child, dx, dy);
  }
}

/**
 * Refines `@openpeach/core`'s `computeLayout` output to apply React Native Flexbox
 * semantics (`flex: 1` filling parent height, `justifyContent`, and `alignItems`
 * using each child's true measured dimensions).
 */
export function applyReactNativeFlexLayout(
  node: LayoutNode,
  containerRect?: Rect,
  parentDirection?: 'column' | 'row',
  parentAlign?: string,
  parentWraps = false,
  parentHasDefiniteHeight = true
): LayoutNode {
  const style = node.style ?? {};
  const rawStyle = style as Record<string, unknown>;
  const aspectRatio = parseAspectRatio(rawStyle.aspectRatio);
  // Yoga lays children out inside per-side border + padding.
  const border = style.borderWidth ?? 0;
  const borderTop = typeof rawStyle.borderTopWidth === 'number' ? rawStyle.borderTopWidth : border;
  const borderBottom = typeof rawStyle.borderBottomWidth === 'number' ? rawStyle.borderBottomWidth : border;
  const borderLeft = typeof rawStyle.borderLeftWidth === 'number' ? rawStyle.borderLeftWidth : border;
  const borderRight = typeof rawStyle.borderRightWidth === 'number' ? rawStyle.borderRightWidth : border;
  const padTop = (style.paddingTop ?? style.paddingVertical ?? style.padding ?? 0) + borderTop;
  const padBottom = (style.paddingBottom ?? style.paddingVertical ?? style.padding ?? 0) + borderBottom;
  const padLeft = (style.paddingLeft ?? style.paddingHorizontal ?? style.padding ?? 0) + borderLeft;
  const padRight = (style.paddingRight ?? style.paddingHorizontal ?? style.padding ?? 0) + borderRight;

  if (containerRect) {
    if (!parentDirection) {
      // Root node: if flex > 0, fill container
      if ((style.flex ?? 0) > 0) {
        if (style.width == null) node.modelRect.width = containerRect.width;
        if (style.height == null) node.modelRect.height = containerRect.height;
      }
    } else if (parentDirection === 'column') {
      // Yoga stretches an item's margin box across the line.
      const selfAlign = style.alignSelf && style.alignSelf !== 'auto' ? style.alignSelf : parentAlign ?? 'stretch';
      if (style.width == null && selfAlign === 'stretch' && !(aspectRatio != null && style.height != null)) {
        const mx =
          (style.marginLeft ?? style.marginHorizontal ?? style.margin ?? 0) +
          (style.marginRight ?? style.marginHorizontal ?? style.margin ?? 0);
        node.modelRect.width = clampSize(containerRect.width - mx, style.minWidth, style.maxWidth);
      }
    } else {
      const selfAlign = style.alignSelf && style.alignSelf !== 'auto' ? style.alignSelf : parentAlign ?? 'stretch';
      // In a wrapping row, cross-axis stretch is per flex line (applied once lines are broken).
      if (
        style.height == null &&
        parentHasDefiniteHeight &&
        !parentWraps &&
        selfAlign === 'stretch' &&
        !(aspectRatio != null && style.width != null)
      ) {
        const my =
          (style.marginTop ?? style.marginVertical ?? style.margin ?? 0) +
          (style.marginBottom ?? style.marginVertical ?? style.margin ?? 0);
        node.modelRect.height = clampSize(containerRect.height - my, style.minHeight, style.maxHeight);
      }
    }
    node.presentationRect = { ...node.modelRect };
  }

  // Apply Yoga aspectRatio (width / height) when one axis is auto.
  if (aspectRatio != null) {
    if (style.height != null && style.width == null) {
      node.modelRect.width = Math.round(clampSize(node.modelRect.height * aspectRatio, style.minWidth, style.maxWidth) * 100) / 100;
      node.presentationRect = { ...node.modelRect };
    } else if (style.width != null && style.height == null) {
      node.modelRect.height = Math.round(clampSize(node.modelRect.width / aspectRatio, style.minHeight, style.maxHeight) * 100) / 100;
      node.presentationRect = { ...node.modelRect };
    } else if (style.width == null && style.height == null) {
      if (node.modelRect.width > 0) {
        node.modelRect.height = Math.round(clampSize(node.modelRect.width / aspectRatio, style.minHeight, style.maxHeight) * 100) / 100;
        node.presentationRect = { ...node.modelRect };
      } else if (node.modelRect.height > 0) {
        node.modelRect.width = Math.round(clampSize(node.modelRect.height * aspectRatio, style.minWidth, style.maxWidth) * 100) / 100;
        node.presentationRect = { ...node.modelRect };
      }
    }
  }

  const selfAlignForHeight =
    style.alignSelf && style.alignSelf !== 'auto' ? style.alignSelf : parentAlign ?? 'stretch';
  const hasDefiniteHeight =
    !parentDirection ||
    style.height != null ||
    (style.position === 'absolute' && typeof style.top === 'number' && typeof style.bottom === 'number') ||
    (aspectRatio != null && node.modelRect.height > 0) ||
    (parentHasDefiniteHeight &&
      parentDirection === 'column' &&
      ((style.flex ?? 0) > 0 || (style.flexGrow ?? 0) > 0)) ||
    (parentHasDefiniteHeight &&
      parentDirection === 'row' &&
      !parentWraps &&
      selfAlignForHeight === 'stretch');

  const innerX = node.modelRect.x + padLeft;
  const innerY = node.modelRect.y + padTop;
  const innerW = Math.max(0, node.modelRect.width - padLeft - padRight);
  const innerH = Math.max(0, node.modelRect.height - padTop - padBottom);
  const innerRect: Rect = { x: innerX, y: innerY, width: innerW, height: innerH };

  if (node.children.length === 0) {
    return node;
  }

  const direction: 'column' | 'row' = style.flexDirection === 'row' ? 'row' : 'column';
  const rowGap = typeof rawStyle.rowGap === 'number' ? rawStyle.rowGap : (style.gap ?? 0);
  const columnGap = typeof rawStyle.columnGap === 'number' ? rawStyle.columnGap : (style.gap ?? 0);
  const gap = direction === 'column' ? rowGap : columnGap;
  const justify = style.justifyContent ?? 'flex-start';
  const align = style.alignItems ?? 'stretch';

  const flowChildren = node.children.filter((c) => (c.style as any)?.position !== 'absolute');
  const absChildren = node.children.filter((c) => (c.style as any)?.position === 'absolute');
  const totalGap = gap * Math.max(0, flowChildren.length - 1);

  // Distribute flex space along the main axis BEFORE recursing into children
  if (style.flexWrap !== 'wrap' && flowChildren.length > 0) {
    // `flex: n` grows from a zero basis; a lone `flexGrow` (auto basis) grows from the item's
    // content size, which the measured rect already is.
    const growOf = (cs: NonNullable<LayoutNode['style']>): number =>
      (cs.flex ?? 0) > 0 ? (cs.flex ?? 0) : Math.max(0, cs.flexGrow ?? 0);
    const totalFlex = flowChildren.reduce((sum, c) => sum + growOf(c.style ?? {}), 0);
    // `flex: n` resolves to flexBasis 0, and Yoga floors every flex basis at the item's own
    // padding + border on that axis (YGNodeComputeFlexBasisForChild); only the rest is shared.
    const flexBasis = (cs: NonNullable<LayoutNode['style']>, axis: 'column' | 'row'): number => {
      const rcs = cs as Record<string, unknown>;
      const bw = cs.borderWidth ?? 0;
      const bt = typeof rcs.borderTopWidth === 'number' ? rcs.borderTopWidth : bw;
      const bb = typeof rcs.borderBottomWidth === 'number' ? rcs.borderBottomWidth : bw;
      const bl = typeof rcs.borderLeftWidth === 'number' ? rcs.borderLeftWidth : bw;
      const br = typeof rcs.borderRightWidth === 'number' ? rcs.borderRightWidth : bw;
      return axis === 'column'
        ? bt +
            bb +
            (cs.paddingTop ?? cs.paddingVertical ?? cs.padding ?? 0) +
            (cs.paddingBottom ?? cs.paddingVertical ?? cs.padding ?? 0)
        : bl +
            br +
            (cs.paddingLeft ?? cs.paddingHorizontal ?? cs.padding ?? 0) +
            (cs.paddingRight ?? cs.paddingHorizontal ?? cs.padding ?? 0);
    };
    if (totalFlex > 0) {
      if (direction === 'column' && hasDefiniteHeight) {
        const fixedH =
          flowChildren.reduce((sum, c) => {
            const cs = c.style ?? {};
            const mt = cs.marginTop ?? cs.marginVertical ?? cs.margin ?? 0;
            const mb = cs.marginBottom ?? cs.marginVertical ?? cs.margin ?? 0;
            return (
              sum +
              mt +
              mb +
              ((cs.flex ?? 0) > 0 && cs.height == null ? flexBasis(cs, 'column') : c.modelRect.height)
            );
          }, 0) + totalGap;
        const availH = Math.max(0, innerH - fixedH);
        for (const c of flowChildren) {
          const cs = c.style ?? {};
          const grow = growOf(cs);
          if (grow > 0 && cs.height == null) {
            const basis = (cs.flex ?? 0) > 0 ? flexBasis(cs, 'column') : c.modelRect.height;
            c.modelRect.height = Math.round((basis + (availH * grow) / totalFlex) * 100) / 100;
            c.presentationRect = { ...c.modelRect };
          }
        }
      } else if (direction === 'row') {
        const fixedW =
          flowChildren.reduce((sum, c) => {
            const cs = c.style ?? {};
            const ml = cs.marginLeft ?? cs.marginHorizontal ?? cs.margin ?? 0;
            const mr = cs.marginRight ?? cs.marginHorizontal ?? cs.margin ?? 0;
            return (
              sum +
              ml +
              mr +
              ((cs.flex ?? 0) > 0 && cs.width == null ? flexBasis(cs, 'row') : c.modelRect.width)
            );
          }, 0) + totalGap;
        const availW = Math.max(0, innerW - fixedW);
        for (const c of flowChildren) {
          const cs = c.style ?? {};
          const grow = growOf(cs);
          if (grow > 0 && cs.width == null) {
            const basis = (cs.flex ?? 0) > 0 ? flexBasis(cs, 'row') : c.modelRect.width;
            c.modelRect.width = Math.round((basis + (availW * grow) / totalFlex) * 100) / 100;
            c.presentationRect = { ...c.modelRect };
          }
        }
      }
    }
  }

  for (const child of flowChildren) {
    applyReactNativeFlexLayout(
      child,
      innerRect,
      direction,
      align,
      style.flexWrap === 'wrap',
      hasDefiniteHeight
    );
  }
  for (const child of absChildren) {
    const cs = (child.style ?? {}) as Record<string, any>;
    if (
      (cs.width == null || cs.width === '100%') &&
      typeof cs.left === 'number' &&
      typeof cs.right === 'number'
    ) {
      child.modelRect.width = Math.max(0, node.modelRect.width - cs.left - cs.right);
      child.presentationRect = { ...child.modelRect };
    }
    if (
      (cs.height == null || cs.height === '100%') &&
      typeof cs.top === 'number' &&
      typeof cs.bottom === 'number'
    ) {
      child.modelRect.height = Math.max(0, node.modelRect.height - cs.top - cs.bottom);
      child.presentationRect = { ...child.modelRect };
    }
    applyReactNativeFlexLayout(child, innerRect, undefined, undefined, false, hasDefiniteHeight);
    let targetX = node.modelRect.x;
    let targetY = node.modelRect.y;
    // Without insets on the cross axis, Yoga aligns an absolute child by alignSelf / alignItems.
    const absAlign = cs.alignSelf && cs.alignSelf !== 'auto' ? cs.alignSelf : align;
    if (typeof cs.left === 'number') targetX = node.modelRect.x + cs.left;
    else if (typeof cs.right === 'number') targetX = node.modelRect.x + node.modelRect.width - child.modelRect.width - cs.right;
    else if (direction === 'column' && absAlign === 'center') targetX = innerX + (innerW - child.modelRect.width) / 2;
    else if (direction === 'column' && absAlign === 'flex-end') targetX = innerX + innerW - child.modelRect.width;
    if (typeof cs.top === 'number') targetY = node.modelRect.y + cs.top;
    else if (typeof cs.bottom === 'number') targetY = node.modelRect.y + node.modelRect.height - child.modelRect.height - cs.bottom;
    shiftSubtree(child, targetX - child.modelRect.x, targetY - child.modelRect.y);
  }

  // If this node wasn't stretched to container width and has no explicit width, fit children
  if (
    parentDirection === 'column' &&
    parentAlign &&
    parentAlign !== 'stretch' &&
    style.width == null &&
    flowChildren.length > 0
  ) {
    const childrenW =
      direction === 'row'
        ? flowChildren.reduce((sum, c) => {
            const cs = c.style ?? {};
            const ml = cs.marginLeft ?? cs.marginHorizontal ?? cs.margin ?? 0;
            const mr = cs.marginRight ?? cs.marginHorizontal ?? cs.margin ?? 0;
            return sum + ml + c.modelRect.width + mr;
          }, 0) + totalGap
        : Math.max(...flowChildren.map((c) => c.modelRect.width));
    const fitW = Math.min(containerRect?.width ?? innerW, childrenW + padLeft + padRight);
    if (fitW > 0 && fitW < node.modelRect.width) {
      node.modelRect.width = Math.round(fitW * 100) / 100;
      node.presentationRect = { ...node.modelRect };
    }
  }

  const finalInnerW = Math.max(0, node.modelRect.width - padLeft - padRight);
  let finalInnerH = Math.max(0, node.modelRect.height - padTop - padBottom);

  if (direction === 'column') {
    const contentH =
      flowChildren.reduce((sum, c) => {
        const cs = c.style ?? {};
        const mt = cs.marginTop ?? cs.marginVertical ?? cs.margin ?? 0;
        const mb = cs.marginBottom ?? cs.marginVertical ?? cs.margin ?? 0;
        return sum + mt + c.modelRect.height + mb;
      }, 0) + totalGap;
    // Yoga sizes an auto-height column to its children's margin boxes (negative margins included)
    // unless its parent sizes it: flex in a column parent, or cross-axis stretch in a row parent
    // (in a wrapping row that stretch is per line, applied once the lines are known).
    // Text is measured as one paragraph (nested spans are inline runs, not flex children).
    const sizedByParent =
      !containerRect ||
      node.type === 'Text' ||
      (style.position === 'absolute' && typeof style.top === 'number' && typeof style.bottom === 'number') ||
      (aspectRatio != null && style.height == null) ||
      (parentHasDefiniteHeight &&
        ((style.flex ?? 0) > 0 || (style.flexGrow ?? 0) > 0) &&
        parentDirection !== 'row') ||
      (parentHasDefiniteHeight &&
        parentDirection === 'row' &&
        !parentWraps &&
        (style.alignSelf ?? 'auto') === 'auto' &&
        (parentAlign ?? 'stretch') === 'stretch') ||
      (parentHasDefiniteHeight && parentDirection === 'row' && !parentWraps && style.alignSelf === 'stretch');
    if (style.height == null && !sizedByParent && flowChildren.length > 0) {
      const autoH = clampSize(Math.max(0, contentH) + padTop + padBottom, style.minHeight, style.maxHeight);
      if (Math.abs(autoH - node.modelRect.height) > 1e-6) {
        node.modelRect.height = Math.round(autoH * 100) / 100;
        node.presentationRect = { ...node.modelRect };
        finalInnerH = Math.max(0, node.modelRect.height - padTop - padBottom);
      }
    }
    // Yoga centres / end-aligns overflowing children too (negative free space); the space-*
    // modes fall back to flex-start.
    const remainingH = finalInnerH - contentH;
    const freeH = Math.max(0, remainingH);

    let startY = innerY;
    let extraGap = 0;
    if (justify === 'center') {
      startY = innerY + remainingH / 2;
    } else if (justify === 'flex-end') {
      startY = innerY + remainingH;
    } else if (justify === 'space-between' && flowChildren.length > 1) {
      extraGap = freeH / (flowChildren.length - 1);
    } else if (justify === 'space-around' && flowChildren.length > 0) {
      extraGap = freeH / flowChildren.length;
      startY = innerY + extraGap / 2;
    }

    let cursorY = startY - (node.scrollOffset ?? 0);
    for (let idx = 0; idx < flowChildren.length; idx++) {
      const child = flowChildren[idx]!;
      const cs = child.style ?? {};
      const mt = cs.marginTop ?? cs.marginVertical ?? cs.margin ?? 0;
      const mb = cs.marginBottom ?? cs.marginVertical ?? cs.margin ?? 0;
      const ml = cs.marginLeft ?? cs.marginHorizontal ?? cs.margin ?? 0;
      const mr = cs.marginRight ?? cs.marginHorizontal ?? cs.margin ?? 0;

      const childAlign = cs.alignSelf && cs.alignSelf !== 'auto' ? cs.alignSelf : align;
      let targetX = innerX + ml;
      if (childAlign === 'center') {
        targetX = innerX + (finalInnerW - child.modelRect.width) / 2;
      } else if (childAlign === 'flex-end') {
        targetX = innerX + (finalInnerW - child.modelRect.width) - mr;
      }

      const dx = targetX - child.modelRect.x;
      const dy = cursorY + mt - child.modelRect.y;
      shiftSubtree(child, dx, dy);
      // Yoga places `gap` between margin boxes: a child's margins and the gap add up.
      cursorY += mt + child.modelRect.height + mb + gap + extraGap;
    }
  } else if (style.flexWrap === 'wrap') {
    // Break into lines first: a line is as tall as its tallest margin box, and stretched items
    // fill their own line only.
    const marginsY = (c: LayoutNode): number => {
      const cs = c.style ?? {};
      return (
        (cs.marginTop ?? cs.marginVertical ?? cs.margin ?? 0) +
        (cs.marginBottom ?? cs.marginVertical ?? cs.margin ?? 0)
      );
    };
    const marginsX = (c: LayoutNode): number => {
      const cs = c.style ?? {};
      return (
        (cs.marginLeft ?? cs.marginHorizontal ?? cs.margin ?? 0) +
        (cs.marginRight ?? cs.marginHorizontal ?? cs.margin ?? 0)
      );
    };
    const lines: LayoutNode[][] = [];
    let lineW = 0;
    for (const child of flowChildren) {
      const itemW = marginsX(child) + child.modelRect.width;
      const line = lines.at(-1);
      if (!line || (line.length > 0 && lineW + itemW > finalInnerW + 0.5)) {
        lines.push([child]);
        lineW = itemW + columnGap;
      } else {
        line.push(child);
        lineW += itemW + columnGap;
      }
    }

    let cursorY = innerY;
    for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
      const line = lines[lineIdx]!;
      const lineH = Math.max(...line.map((c) => marginsY(c) + c.modelRect.height));
      for (const c of line) {
        const cs = c.style ?? {};
        const alignSelf = cs.alignSelf ?? 'auto';
        const stretches = alignSelf === 'stretch' || (alignSelf === 'auto' && align === 'stretch');
        if (stretches && cs.height == null) {
          c.modelRect.height = Math.round((lineH - marginsY(c)) * 100) / 100;
          c.presentationRect = { ...c.modelRect };
        }
      }

      const lineContentW =
        line.reduce((sum, c) => sum + marginsX(c) + c.modelRect.width, 0) +
        columnGap * Math.max(0, line.length - 1);
      const remainingW = finalInnerW - lineContentW;
      const freeW = Math.max(0, remainingW);

      let cursorX = innerX;
      let extraGap = 0;
      if (justify === 'center') {
        cursorX = innerX + remainingW / 2;
      } else if (justify === 'flex-end') {
        cursorX = innerX + remainingW;
      } else if (justify === 'space-between' && line.length > 1) {
        extraGap = freeW / (line.length - 1);
      } else if (justify === 'space-around' && line.length > 0) {
        extraGap = freeW / line.length;
        cursorX = innerX + extraGap / 2;
      } else if (justify === 'space-evenly' && line.length > 0) {
        extraGap = freeW / (line.length + 1);
        cursorX = innerX + extraGap;
      }

      for (const child of line) {
        const cs = child.style ?? {};
        const mt = cs.marginTop ?? cs.marginVertical ?? cs.margin ?? 0;
        const mb = cs.marginBottom ?? cs.marginVertical ?? cs.margin ?? 0;
        const ml = cs.marginLeft ?? cs.marginHorizontal ?? cs.margin ?? 0;
        const mr = cs.marginRight ?? cs.marginHorizontal ?? cs.margin ?? 0;
        const childAlign = cs.alignSelf && cs.alignSelf !== 'auto' ? cs.alignSelf : align;
        let targetY = cursorY + mt;
        if (childAlign === 'center') {
          targetY = cursorY + mt + (lineH - mt - mb - child.modelRect.height) / 2;
        } else if (childAlign === 'flex-end') {
          targetY = cursorY + lineH - mb - child.modelRect.height;
        }

        const dx = cursorX + ml - child.modelRect.x;
        const dy = targetY - child.modelRect.y;
        shiftSubtree(child, dx, dy);
        cursorX += ml + child.modelRect.width + mr + columnGap + extraGap;
      }

      cursorY += lineH + (lineIdx < lines.length - 1 ? rowGap : 0);
    }

    const wrappedH = Math.max(0, cursorY - innerY) + padTop + padBottom;
    if (style.height == null && wrappedH > node.modelRect.height) {
      node.modelRect.height = Math.round(wrappedH * 100) / 100;
      node.presentationRect = { ...node.modelRect };
    }
  } else {
    // Size an auto-height non-wrapping row to its tallest flow child's margin box
    // (mirroring Yoga's cross-axis sizing for indefinite-height rows).
    if (style.height == null && !hasDefiniteHeight && flowChildren.length > 0) {
      const maxChildH = Math.max(
        ...flowChildren.map((c) => {
          const cs = c.style ?? {};
          const mt = cs.marginTop ?? cs.marginVertical ?? cs.margin ?? 0;
          const mb = cs.marginBottom ?? cs.marginVertical ?? cs.margin ?? 0;
          return mt + c.modelRect.height + mb;
        })
      );
      const autoH = clampSize(Math.max(0, maxChildH) + padTop + padBottom, style.minHeight, style.maxHeight);
      if (Math.abs(autoH - node.modelRect.height) > 1e-6) {
        node.modelRect.height = Math.round(autoH * 100) / 100;
        node.presentationRect = { ...node.modelRect };
        finalInnerH = Math.max(0, node.modelRect.height - padTop - padBottom);
      }
      // If any child stretches on the cross axis, stretch it to the resolved row inner height.
      for (const c of flowChildren) {
        const cs = c.style ?? {};
        const childAlign = cs.alignSelf && cs.alignSelf !== 'auto' ? cs.alignSelf : align;
        if (childAlign === 'stretch' && cs.height == null) {
          const mt = cs.marginTop ?? cs.marginVertical ?? cs.margin ?? 0;
          const mb = cs.marginBottom ?? cs.marginVertical ?? cs.margin ?? 0;
          c.modelRect.height = Math.round(clampSize(Math.max(0, finalInnerH - mt - mb), cs.minHeight, cs.maxHeight) * 100) / 100;
          c.presentationRect = { ...c.modelRect };
        }
      }
    }
    const marginLeft = (c: LayoutNode): number => {
      const cs = c.style ?? {};
      return cs.marginLeft ?? cs.marginHorizontal ?? cs.margin ?? 0;
    };
    const marginRight = (c: LayoutNode): number => {
      const cs = c.style ?? {};
      return cs.marginRight ?? cs.marginHorizontal ?? cs.margin ?? 0;
    };
    // Yoga lays a row out by margin boxes, as the column branch does.
    const contentW =
      flowChildren.reduce((sum, c) => sum + marginLeft(c) + c.modelRect.width + marginRight(c), 0) +
      totalGap;
    const remainingW = finalInnerW - contentW;
    const freeW = Math.max(0, remainingW);

    let startX = innerX;
    let extraGap = 0;
    if (justify === 'center') {
      startX = innerX + remainingW / 2;
    } else if (justify === 'flex-end') {
      startX = innerX + remainingW;
    } else if (justify === 'space-between' && flowChildren.length > 1) {
      extraGap = freeW / (flowChildren.length - 1);
    } else if (justify === 'space-around' && flowChildren.length > 0) {
      extraGap = freeW / flowChildren.length;
      startX = innerX + extraGap / 2;
    }

    let cursorX = startX;
    for (const child of flowChildren) {
      // Yoga aligns each item's margin box on the cross axis.
      const cs = child.style ?? {};
      const mt = cs.marginTop ?? cs.marginVertical ?? cs.margin ?? 0;
      const mb = cs.marginBottom ?? cs.marginVertical ?? cs.margin ?? 0;
      const childAlign = cs.alignSelf && cs.alignSelf !== 'auto' ? cs.alignSelf : align;
      let targetY = innerY + mt;
      if (childAlign === 'center') {
        targetY = innerY + mt + (finalInnerH - mt - mb - child.modelRect.height) / 2;
      } else if (childAlign === 'flex-end') {
        targetY = innerY + finalInnerH - mb - child.modelRect.height;
      }

      const dx = cursorX + marginLeft(child) - child.modelRect.x;
      const dy = targetY - child.modelRect.y;
      shiftSubtree(child, dx, dy);
      cursorX += marginLeft(child) + child.modelRect.width + marginRight(child) + gap + extraGap;
    }
  }

  return node;
}

/**
 * Rounds every node's layout rectangle to the device's physical pixel grid
 * (`Math.round(v * scale) / scale`), matching Yoga's `YGNodeRoundLayoutResultsToPixelGrid`
 * (`pointScaleFactor = scale`) so borders and views land on integer device pixels without
 * fractional-pixel vertical or horizontal smear.
 */
export function roundLayoutTreeToPixelGrid(node: LayoutNode, scale: number): LayoutNode {
  if (!Number.isFinite(scale) || scale <= 0) return node;
  const snap = (v: number): number => Math.round(v * scale) / scale;
  const r = node.modelRect;
  const left = snap(r.x);
  const top = snap(r.y);
  const right = snap(r.x + r.width);
  const bottom = snap(r.y + r.height);
  node.modelRect = {
    x: left,
    y: top,
    width: Math.max(0, right - left),
    height: Math.max(0, bottom - top),
  };
  node.presentationRect = { ...node.modelRect };
  for (const child of node.children) {
    roundLayoutTreeToPixelGrid(child, scale);
  }
  return node;
}


