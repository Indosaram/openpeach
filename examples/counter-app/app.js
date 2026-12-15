/**
 * OpenPeach Sample App — iOS-style Task & Counter App
 *
 * Runs unmodified in both:
 * 1. Headless QA (`npm run qa`)
 * 2. Browser Canvas Simulator (`npm run serve`)
 */

import { VStack, HStack, Text, Button, TextInput, ScrollView } from '../../packages/sdk/src/index.js';

export function createCounterApp() {
  const state = {
    count: 0,
    draft: '',
    tasks: ['Verify UIKit layout', 'Check spring physics', 'Run CI replay'],
    scrollOffset: 0,
    cardExpanded: false,
  };

  function render() {
    return VStack(
      {
        testID: 'app-root',
        style: {
          width: 393,
          height: 852,
          backgroundColor: '#F2F2F7',
          paddingTop: 58,
          paddingHorizontal: 18,
          gap: 14,
        },
      },
      // Navigation Header
      HStack(
        {
          testID: 'nav-bar',
          style: {
            height: 44,
            alignItems: 'center',
            gap: 10,
          },
        },
        Text('OpenPeach Demo', {
          testID: 'nav-title',
          style: { fontSize: 26, fontWeight: '700', color: '#1C1C1E', flex: 1 },
        })
      ),

      // Spring-animated Counter Card
      VStack(
        {
          testID: 'counter-card',
          spring: { stiffness: 280, damping: 24 },
          style: {
            backgroundColor: '#FFFFFF',
            borderRadius: 18,
            padding: 18,
            gap: 12,
            translateY: state.cardExpanded ? 8 : 0,
            scale: state.cardExpanded ? 1.02 : 1,
          },
        },
        Text('iOS 27 Clean-Room Surface', {
          style: { fontSize: 13, fontWeight: '600', color: '#8E8E93' },
        }),
        Text(`Count: ${state.count}`, {
          testID: 'counter-value',
          style: { fontSize: 32, fontWeight: '700', color: '#1C1C1E' },
        }),
        HStack(
          { style: { gap: 10 } },
          Button({
            testID: 'btn-inc',
            title: '+1 Increment',
            style: { flex: 1, backgroundColor: '#007AFF' },
            onPress: () => {
              state.count += 1;
              state.cardExpanded = !state.cardExpanded;
            },
          }),
          Button({
            testID: 'btn-reset',
            title: 'Reset',
            style: { width: 96, backgroundColor: '#E5E5EA' },
            textStyle: { color: '#1C1C1E' },
            onPress: () => {
              state.count = 0;
              state.cardExpanded = false;
            },
          })
        )
      ),

      // Task Input Row
      HStack(
        { style: { gap: 8 } },
        TextInput({
          testID: 'task-input',
          value: state.draft,
          placeholder: 'Add QA checklist item...',
          style: { flex: 1, backgroundColor: '#FFFFFF' },
          onChangeText: (val) => {
            state.draft = val;
          },
        }),
        Button({
          testID: 'btn-add-task',
          title: 'Add',
          style: { width: 72, backgroundColor: '#34C759' },
          onPress: () => {
            const trimmed = state.draft.trim();
            if (trimmed) {
              state.tasks = [trimmed, ...state.tasks];
              state.draft = '';
            }
          },
        })
      ),

      // Scrollable Checklist
      ScrollView(
        {
          testID: 'task-list',
          scrollOffset: state.scrollOffset,
          onScroll: (dy) => {
            state.scrollOffset = Math.max(0, Math.min(300, state.scrollOffset + dy));
          },
          style: {
            flex: 1,
            gap: 10,
            paddingBottom: 24,
          },
        },
        ...state.tasks.map((task, idx) =>
          VStack(
            {
              testID: `task-item-${idx}`,
              style: {
                backgroundColor: '#FFFFFF',
                borderRadius: 14,
                padding: 14,
              },
            },
            Text(task, {
              testID: `task-text-${idx}`,
              style: { fontSize: 15, color: '#1C1C1E' },
            })
          )
        )
      )
    );
  }

  return { state, render };
}

export function runDefaultQAFlow(qa) {
  qa.assertText('counter-value', 'Count: 0');
  qa.tap('btn-inc');
  qa.advanceFrames(6);
  qa.assertText('counter-value', 'Count: 1');

  qa.tap('btn-inc');
  qa.advanceFrames(6);
  qa.assertText('counter-value', 'Count: 2');

  qa.typeText('task-input', 'Ship OpenPeach v0.1');
  qa.tap('btn-add-task');
  qa.advanceFrames(4);
  qa.assertText('task-text-0', 'Ship OpenPeach v0.1');

  qa.tap('btn-reset');
  qa.advanceFrames(6);
  qa.assertText('counter-value', 'Count: 0');

  return qa.trace;
}
