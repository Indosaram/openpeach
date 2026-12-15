/**
 * OpenPeach SDK — Declarative Clean-Room Primitives
 *
 * Bridges React Native / SwiftUI-style component trees directly into
 * the OpenPeach Scene Graph without touching the browser DOM.
 */

export function View(props = {}, ...children) {
  return {
    type: 'View',
    ...props,
    children: children.flat().filter(Boolean),
  };
}

export function VStack(props = {}, ...children) {
  return View(
    {
      ...props,
      style: { flexDirection: 'column', ...(props.style ?? {}) },
    },
    ...children
  );
}

export function HStack(props = {}, ...children) {
  return View(
    {
      ...props,
      style: { flexDirection: 'row', ...(props.style ?? {}) },
    },
    ...children
  );
}

export function Text(text, props = {}) {
  return {
    type: 'Text',
    text: String(text ?? ''),
    ...props,
    children: [],
  };
}

export function Button({ title, onPress, testID, style = {}, textStyle = {}, ...rest }) {
  return {
    type: 'Button',
    testID,
    accessibilityLabel: rest.accessibilityLabel ?? title,
    onPress,
    style: {
      paddingVertical: 12,
      paddingHorizontal: 16,
      borderRadius: 12,
      backgroundColor: '#007AFF',
      alignItems: 'center',
      ...style,
    },
    ...rest,
    children: [
      Text(title, {
        style: {
          color: '#FFFFFF',
          fontSize: 16,
          fontWeight: '600',
          ...textStyle,
        },
      }),
    ],
  };
}

export function TextInput({
  value = '',
  placeholder = '',
  onChangeText,
  testID,
  style = {},
  ...rest
}) {
  return {
    type: 'TextInput',
    testID,
    text: value,
    placeholder,
    onChangeText,
    style: {
      paddingVertical: 10,
      paddingHorizontal: 12,
      borderRadius: 10,
      backgroundColor: '#F2F2F7',
      borderColor: '#D1D1D6',
      borderWidth: 1,
      fontSize: 15,
      color: '#1C1C1E',
      ...style,
    },
    ...rest,
    children: [],
  };
}

export function ScrollView({ scrollOffset = 0, onScroll, style = {}, ...rest }, ...children) {
  return {
    type: 'ScrollView',
    scrollOffset,
    onScroll,
    style: {
      overflow: 'hidden',
      flexDirection: 'column',
      ...style,
    },
    ...rest,
    children: children.flat().filter(Boolean),
  };
}
