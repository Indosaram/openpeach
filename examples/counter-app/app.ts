/**
 * OpenPeach Sample App — iOS 27 Liquid Glass Task & Counter App
 *
 * Runs unmodified in:
 * 1. Headless QA (`bun packages/cli/src/cli.ts test`)
 * 2. `.oprec` Recording & Go-Live Resume (`record` / `replay`)
 * 3. Multi-Worker WebGPU/Canvas2D Browser Host (`serve`)
 */

import { VStack, HStack, Text, Button, TextInput, ScrollView } from '../../packages/sdk/src/index.js';
import type { QARunner } from '../../packages/core/src/qa.ts';
import { renderEnvironmentForDevice, type RenderEnvironment } from '../../packages/core/src/frameloop.ts';

export interface CounterAppState {
  count: number;
  draft: string;
  tasks: string[];
  completedTasks: Record<string, boolean>;
  scrollOffset: number;
  cardExpanded: boolean;
  glassIntensity: number;
}

export interface CounterAppInstance {
  state: CounterAppState;
  render: (environment?: RenderEnvironment) => any;
}

export function createCounterApp(): CounterAppInstance {
  const state: CounterAppState = {
    count: 0,
    draft: '',
    tasks: [
      'Verify UIKit layout metrics',
      'Check spring physics & hit-testing',
      'Stream CPU scene diffs over WS',
      'Validate Liquid Glass backdrop pass',
      'Run .oprec Go-Live Resume replay',
    ],
    completedTasks: {},
    scrollOffset: 0,
    cardExpanded: false,
    glassIntensity: 1,
  };

  function submitDraftTask() {
    const trimmed = state.draft.trim();
    if (trimmed) {
      state.tasks = [trimmed, ...state.tasks];
      state.draft = '';
    }
  }

  function render(environment: RenderEnvironment = renderEnvironmentForDevice()) {
    return VStack(
      {
        testID: 'app-root',
        style: {
          width: environment.width,
          height: environment.height,
          backgroundColor: '#E9EEF8',
          paddingTop: environment.safeArea.top,
          paddingHorizontal: 18,
          gap: 14,
        },
      },
      // Liquid Glass Navigation Header
      HStack(
        {
          testID: 'nav-bar',
          glass: {
            blurRadius: 22,
            tintColor: 'rgba(255, 255, 255, 0.56)',
            borderHighlight: 'rgba(255, 255, 255, 0.85)',
            saturation: 1.8,
            specularOpacity: 0.45,
          },
          style: {
            height: 54,
            borderRadius: 20,
            paddingHorizontal: 16,
            backgroundColor: 'rgba(255, 255, 255, 0.56)',
            borderColor: 'rgba(255, 255, 255, 0.78)',
            borderWidth: 1,
            alignItems: 'center',
            gap: 10,
          },
        },
        Text('OpenPeach', {
          testID: 'nav-title',
          style: { fontSize: 22, fontWeight: '700', color: '#111827', flex: 1 },
        }),
        VStack(
          {
            testID: 'status-pill',
            spring: { stiffness: 320, damping: 22 },
            style: {
              width: 96,
              height: 28,
              borderRadius: 14,
              backgroundColor: state.count > 0 ? '#007AFF' : '#E2E8F0',
              alignItems: 'center',
              paddingTop: 5,
              scale: state.cardExpanded ? 1.06 : 1,
            },
          },
          Text(state.count > 0 ? `LIVE #${state.count}` : 'IDLE', {
            testID: 'status-pill-text',
            style: {
              fontSize: 12,
              fontWeight: '700',
              color: state.count > 0 ? '#FFFFFF' : '#475569',
            },
          })
        )
      ),

      // Spring-Animated Liquid Glass Counter Card
      VStack(
        {
          testID: 'counter-card',
          spring: { stiffness: 280, damping: 22 },
          glass: {
            blurRadius: 26,
            tintColor: 'rgba(255, 255, 255, 0.64)',
            borderHighlight: 'rgba(255, 255, 255, 0.92)',
            saturation: 1.9,
            specularOpacity: 0.55,
          },
          style: {
            backgroundColor: 'rgba(255, 255, 255, 0.68)',
            borderColor: 'rgba(255, 255, 255, 0.85)',
            borderWidth: 1.5,
            borderRadius: 24,
            padding: 18,
            gap: 12,
            translateY: state.cardExpanded ? 6 : 0,
            scale: state.cardExpanded ? 1.02 : 1,
          },
        },
        Text('iOS 27 Liquid Glass Surface', {
          testID: 'card-subtitle',
          style: { fontSize: 12, fontWeight: '600', color: '#64748B' },
        }),
        Text(`Count: ${state.count}`, {
          testID: 'counter-value',
          style: { fontSize: 34, fontWeight: '700', color: '#0F172A' },
        }),
        HStack(
          { style: { gap: 10 } },
          Button({
            testID: 'btn-inc',
            title: '+1 Increment',
            style: { flex: 1, backgroundColor: '#007AFF', borderRadius: 14 },
            onPress: () => {
              state.count += 1;
              state.cardExpanded = !state.cardExpanded;
            },
          }),
          Button({
            testID: 'btn-reset',
            title: 'Reset',
            style: { width: 92, backgroundColor: 'rgba(226, 232, 240, 0.9)', borderRadius: 14 },
            textStyle: { color: '#1E293B' },
            onPress: () => {
              state.count = 0;
              state.cardExpanded = false;
            },
          })
        )
      ),

      // Task Input Row
      HStack(
        { testID: 'task-input-row', style: { gap: 8 } },
        TextInput({
          testID: 'task-input',
          value: state.draft,
          placeholder: 'Add QA checklist item...',
          style: {
            flex: 1,
            backgroundColor: 'rgba(255, 255, 255, 0.86)',
            borderColor: 'rgba(148, 163, 184, 0.45)',
            borderRadius: 14,
          },
          onChangeText: (val: string) => {
            state.draft = val;
          },
          onSubmitEditing: () => {
            submitDraftTask();
          },
        }),
        Button({
          testID: 'btn-add-task',
          title: 'Add',
          style: { width: 74, backgroundColor: '#34C759', borderRadius: 14 },
          onPress: () => {
            submitDraftTask();
          },
        })
      ),

      // Section Label
      Text(`Checklist (${state.tasks.length})`, {
        testID: 'checklist-header',
        style: { fontSize: 13, fontWeight: '600', color: '#475569' },
      }),

      // Scrollable Checklist
      ScrollView(
        {
          testID: 'task-list',
          scrollOffset: state.scrollOffset,
          onScroll: (dy: number) => {
            state.scrollOffset = Math.max(0, Math.min(360, state.scrollOffset + dy));
          },
          style: {
            flex: 1,
            gap: 10,
            paddingBottom: 24,
          },
        },
        ...state.tasks.map((task, idx) => {
          const isDone = Boolean(state.completedTasks[task]);
          return VStack(
            {
              testID: `task-item-${idx}`,
              spring: idx === 0 ? { stiffness: 300, damping: 24 } : undefined,
              glass: {
                blurRadius: 14,
                tintColor: isDone ? 'rgba(220, 252, 231, 0.78)' : 'rgba(255, 255, 255, 0.72)',
                borderHighlight: isDone ? 'rgba(52, 199, 89, 0.7)' : 'rgba(255, 255, 255, 0.85)',
              },
              style: {
                backgroundColor: isDone ? 'rgba(220, 252, 231, 0.82)' : 'rgba(255, 255, 255, 0.78)',
                borderColor: isDone ? 'rgba(52, 199, 89, 0.75)' : 'rgba(255, 255, 255, 0.85)',
                borderWidth: isDone ? 1.5 : 1,
                borderRadius: 16,
                padding: 14,
              },
              onPress: () => {
                state.completedTasks[task] = !state.completedTasks[task];
              },
            },
            Text(task, {
              testID: `task-text-${idx}`,
              style: {
                fontSize: 15,
                fontWeight: '500',
                color: isDone ? '#15803D' : '#1E293B',
              },
            })
          );
        })
      )
    );
  }

  return { state, render };
}

export function runDefaultQAFlow(qa: QARunner) {
  qa.assertText('counter-value', 'Count: 0');
  qa.tap('btn-inc');
  qa.advanceFrames(6);
  qa.assertText('counter-value', 'Count: 1');

  qa.tap('btn-inc');
  qa.advanceFrames(6);
  qa.assertText('counter-value', 'Count: 2');

  qa.typeText('task-input', 'Ship OpenPeach v0.2');
  qa.tap('btn-add-task');
  qa.advanceFrames(4);
  qa.assertText('task-text-0', 'Ship OpenPeach v0.2');

  qa.scroll('task-list', 48);
  qa.advanceFrames(3);

  qa.tap('btn-reset');
  qa.advanceFrames(6);
  qa.assertText('counter-value', 'Count: 0');

  return qa.trace;
}
