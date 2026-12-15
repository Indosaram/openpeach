/**
 * OpenPeach Core — Clean-room Scene Graph, Layout Engine,
 * Model/Presentation Layer Separation, Spring Physics & Hit Testing.
 */

export const DEFAULT_SPRING = {
  stiffness: 260,
  damping: 26,
  mass: 1,
  precision: 0.01,
};

/**
 * Steps a damped harmonic oscillator (Core Animation style spring).
 */
export function stepSpring(state, target, dtSec, config = DEFAULT_SPRING) {
  const { stiffness, damping, mass, precision } = { ...DEFAULT_SPRING, ...config };
  const clampedDt = Math.min(Math.max(dtSec, 0.001), 0.05);
  const displacement = state.value - target;
  const springForce = -stiffness * displacement;
  const dampingForce = -damping * state.velocity;
  const acceleration = (springForce + dampingForce) / mass;

  const nextVelocity = state.velocity + acceleration * clampedDt;
  const nextValue = state.value + nextVelocity * clampedDt;

  const settled =
    Math.abs(nextValue - target) <= precision &&
    Math.abs(nextVelocity) <= precision;

  return {
    value: settled ? target : nextValue,
    velocity: settled ? 0 : nextVelocity,
    settled,
  };
}

/**
 * Estimates single-line or multi-line text metrics deterministically
 * (mimicking platform text measurement including empty-string line height).
 */
export function measureText(text, style = {}, maxWidth = Infinity) {
  const fontSize = style.fontSize ?? 16;
  const lineHeight = style.lineHeight ?? Math.round(fontSize * 1.35);
  const content = text && text.length > 0 ? String(text) : 'I'; // Reserve line height even when empty
  const avgCharWidth = fontSize * 0.56;
  const rawWidth = content.length * avgCharWidth;

  if (!Number.isFinite(maxWidth) || maxWidth <= 0 || rawWidth <= maxWidth) {
    return {
      width: text && text.length > 0 ? Math.ceil(rawWidth + 0.001) : 0,
      height: lineHeight,
      lines: [text ?? ''],
    };
  }

  const charsPerLine = Math.max(1, Math.floor(maxWidth / avgCharWidth));
  const lines = [];
  for (let i = 0; i < content.length; i += charsPerLine) {
    lines.push(content.slice(i, i + charsPerLine));
  }
  return {
    width: Math.min(maxWidth, Math.ceil(charsPerLine * avgCharWidth + 0.001)),
    height: lines.length * lineHeight,
    lines,
  };
}

/**
 * Clean-room Flexbox-inspired layout engine for the Model Layer.
 * Computes exact { x, y, width, height } rects for every node in the tree.
 */
export function computeLayout(node, available = { x: 0, y: 0, width: 393, height: 852 }) {
  const style = node.style ?? {};
  const padTop = style.paddingTop ?? style.paddingVertical ?? style.padding ?? 0;
  const padBottom = style.paddingBottom ?? style.paddingVertical ?? style.padding ?? 0;
  const padLeft = style.paddingLeft ?? style.paddingHorizontal ?? style.padding ?? 0;
  const padRight = style.paddingRight ?? style.paddingHorizontal ?? style.padding ?? 0;

  let width = style.width ?? available.width;
  let height = style.height ?? null;

  if (node.type === 'Text' || node.type === 'TextInput') {
    const innerMax = Math.max(0, width - padLeft - padRight);
    const metrics = measureText(node.text ?? node.placeholder ?? '', style, innerMax);
    if (style.width == null && style.alignSelf !== 'stretch' && style.flex == null) {
      width = Math.min(available.width, metrics.width + padLeft + padRight);
    }
    if (height == null) {
      height = metrics.height + padTop + padBottom;
    }
  }

  const direction = style.flexDirection ?? 'column';
  const gap = style.gap ?? 0;
  const children = node.children ?? [];

  const innerX = available.x + padLeft;
  const innerY = available.y + padTop;
  const innerWidth = Math.max(0, width - padLeft - padRight);
  const innerHeight =
    height != null
      ? Math.max(0, height - padTop - padBottom)
      : Math.max(0, available.height - padTop - padBottom);

  const laidOutChildren = [];

  if (direction === 'row') {
    const totalGap = gap * Math.max(0, children.length - 1);
    const flexChildren = children.filter((c) => (c.style?.flex ?? 0) > 0);
    const totalFlex = flexChildren.reduce((sum, c) => sum + (c.style?.flex ?? 0), 0);

    // First pass: measure fixed/intrinsic children
    let fixedWidth = 0;
    const preMeasured = children.map((child) => {
      if ((child.style?.flex ?? 0) > 0) return null;
      const measured = computeLayout(child, {
        x: 0,
        y: 0,
        width: child.style?.width ?? innerWidth,
        height: child.style?.height ?? innerHeight,
      });
      fixedWidth += measured.modelRect.width;
      return measured;
    });

    const remainingWidth = Math.max(0, innerWidth - fixedWidth - totalGap);
    let cursorX = innerX;
    let maxChildHeight = 0;

    children.forEach((child, idx) => {
      const flex = child.style?.flex ?? 0;
      const childW =
        flex > 0
          ? (remainingWidth * flex) / totalFlex
          : preMeasured[idx].modelRect.width;
      const laid = computeLayout(child, {
        x: cursorX,
        y: innerY,
        width: childW,
        height: child.style?.height ?? innerHeight,
      });
      laidOutChildren.push(laid);
      cursorX += laid.modelRect.width + gap;
      maxChildHeight = Math.max(maxChildHeight, laid.modelRect.height);
    });

    if (height == null) {
      height = maxChildHeight + padTop + padBottom;
    }
  } else {
    // column layout
    const totalGap = gap * Math.max(0, children.length - 1);
    const flexChildren = children.filter((c) => (c.style?.flex ?? 0) > 0);
    const totalFlex = flexChildren.reduce((sum, c) => sum + (c.style?.flex ?? 0), 0);

    let fixedHeight = 0;
    const preMeasured = children.map((child) => {
      if ((child.style?.flex ?? 0) > 0) return null;
      const measured = computeLayout(child, {
        x: innerX,
        y: 0,
        width: child.style?.width ?? innerWidth,
        height: child.style?.height ?? innerHeight,
      });
      fixedHeight += measured.modelRect.height;
      return measured;
    });

    const remainingHeight = Math.max(0, innerHeight - fixedHeight - totalGap);
    let cursorY = innerY - (node.scrollOffset ?? 0);

    children.forEach((child, idx) => {
      const flex = child.style?.flex ?? 0;
      const childH =
        flex > 0
          ? (remainingHeight * flex) / totalFlex
          : preMeasured[idx].modelRect.height;
      const childW = child.style?.width ?? innerWidth;
      let childX = innerX;
      if (style.alignItems === 'center') {
        childX = innerX + (innerWidth - childW) / 2;
      } else if (style.alignItems === 'flex-end') {
        childX = innerX + (innerWidth - childW);
      }

      const laid = computeLayout(child, {
        x: childX,
        y: cursorY,
        width: childW,
        height: childH,
      });
      laidOutChildren.push(laid);
      cursorY += laid.modelRect.height + gap;
    });

    if (height == null) {
      const contentH =
        laidOutChildren.reduce((s, c) => s + c.modelRect.height, 0) + totalGap;
      height = contentH + padTop + padBottom;
    }
  }

  const modelRect = {
    x: Math.round(available.x * 100) / 100,
    y: Math.round(available.y * 100) / 100,
    width: Math.round(width * 100) / 100,
    height: Math.round(height * 100) / 100,
  };

  return {
    ...node,
    modelRect,
    presentationRect: { ...modelRect },
    presentationTransform: {
      translateX: style.translateX ?? 0,
      translateY: style.translateY ?? 0,
      scale: style.scale ?? 1,
      opacity: style.opacity ?? 1,
    },
    children: laidOutChildren,
  };
}

/**
 * Hit-tests the Presentation Layer (matching visual position during animations).
 * Returns the deepest interactive node (or deepest node) under (x, y).
 */
export function hitTest(node, x, y, interactiveOnly = true) {
  if (!node || (node.presentationTransform?.opacity ?? 1) <= 0.01) {
    return null;
  }

  const rect = node.presentationRect ?? node.modelRect;
  const tx = node.presentationTransform?.translateX ?? 0;
  const ty = node.presentationTransform?.translateY ?? 0;
  const left = rect.x + tx;
  const top = rect.y + ty;
  const inside = x >= left && x <= left + rect.width && y >= top && y <= top + rect.height;

  if (!inside && node.style?.overflow === 'hidden') {
    return null;
  }

  // Traverse in reverse paint order (top-most child first)
  const children = node.children ?? [];
  for (let i = children.length - 1; i >= 0; i--) {
    const hit = hitTest(children[i], x, y, interactiveOnly);
    if (hit) return hit;
  }

  if (!inside) return null;
  if (!interactiveOnly) return node;

  const isInteractive =
    typeof node.onPress === 'function' ||
    typeof node.onChangeText === 'function' ||
    node.type === 'Button' ||
    node.type === 'TextInput' ||
    node.type === 'ScrollView';

  return isInteractive ? node : null;
}

/**
 * Finds a node by testID in the scene tree.
 */
export function findByTestId(node, testId) {
  if (!node) return null;
  if (node.testID === testId) return node;
  for (const child of node.children ?? []) {
    const found = findByTestId(child, testId);
    if (found) return found;
  }
  return null;
}

/**
 * Extracts a clean Accessibility Tree for automated QA and UI inspection.
 */
export function buildAccessibilityTree(node) {
  if (!node) return null;
  const rect = node.presentationRect ?? node.modelRect;
  const tx = node.presentationTransform?.translateX ?? 0;
  const ty = node.presentationTransform?.translateY ?? 0;

  return {
    type: node.type,
    testID: node.testID ?? null,
    role: node.accessibilityRole ?? inferRole(node.type),
    label: node.accessibilityLabel ?? node.text ?? node.placeholder ?? null,
    value: node.type === 'TextInput' ? (node.text ?? '') : undefined,
    bounds: {
      x: Math.round(rect.x + tx),
      y: Math.round(rect.y + ty),
      width: Math.round(rect.width),
      height: Math.round(rect.height),
    },
    children: (node.children ?? []).map(buildAccessibilityTree),
  };
}

function inferRole(type) {
  switch (type) {
    case 'Button':
      return 'button';
    case 'Text':
      return 'text';
    case 'TextInput':
      return 'textbox';
    case 'ScrollView':
      return 'scrollview';
    default:
      return 'container';
  }
}
