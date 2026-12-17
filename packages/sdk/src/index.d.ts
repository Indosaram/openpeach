import type { NodeStyle, SceneNodeInput } from '../../core/src/scene.ts';

export type SdkNodeProps = Partial<SceneNodeInput>;

/** A child slot: falsy values are dropped and one level of arrays is flattened. */
export type SdkChild = SceneNodeInput | SceneNodeInput[] | false | null | undefined;

export type SdkNode = SceneNodeInput & { children: SceneNodeInput[] };

export function View(props?: SdkNodeProps, ...children: SdkChild[]): SdkNode;
export function VStack(props?: SdkNodeProps, ...children: SdkChild[]): SdkNode;
export function HStack(props?: SdkNodeProps, ...children: SdkChild[]): SdkNode;
export function Text(text: unknown, props?: SdkNodeProps): SdkNode;

export interface ButtonProps extends SdkNodeProps {
  title: string;
  onPress?: SceneNodeInput['onPress'];
  textStyle?: NodeStyle;
}
export function Button(props: ButtonProps): SdkNode;

export interface TextInputProps extends SdkNodeProps {
  value?: string;
  placeholder?: string;
  onChangeText?: (value: string) => void;
}
export function TextInput(props: TextInputProps): SdkNode;

export interface ScrollViewProps extends SdkNodeProps {
  scrollOffset?: number;
  onScroll?: (deltaY: number) => void;
}
export function ScrollView(props: ScrollViewProps, ...children: SdkChild[]): SdkNode;
