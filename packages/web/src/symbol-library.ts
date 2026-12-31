/**
 * @openpeach/web — Live Control Symbol Library (Cupertino / Material / Team)
 * & Replace-With (`D`) Code Snippet Generator.
 *
 * Pure browser-safe TypeScript, zero external dependencies.
 */

import {
  CUPERTINO_SYMBOLS,
  MATERIAL_SYMBOLS,
  type SymbolDefinition,
  type SymbolLibraryKind,
} from './canvas-controller.ts';

export interface SymbolSearchFilter {
  library?: SymbolLibraryKind | 'all';
  category?: string;
  query?: string;
}

export type ReplacementCodeTarget = 'swiftui' | 'react-native';

export class SymbolLibraryRegistry {
  private readonly teamSymbols = new Map<string, SymbolDefinition>();

  registerTeamSymbol(symbol: Omit<SymbolDefinition, 'library'>): SymbolDefinition {
    const def: SymbolDefinition = {
      ...structuredClone(symbol),
      library: 'team',
    };
    this.teamSymbols.set(def.id, def);
    return structuredClone(def);
  }

  unregisterTeamSymbol(symbolId: string): boolean {
    return this.teamSymbols.delete(symbolId);
  }

  list(filter: SymbolSearchFilter = {}): SymbolDefinition[] {
    const all: SymbolDefinition[] = [
      ...CUPERTINO_SYMBOLS,
      ...MATERIAL_SYMBOLS,
      ...this.teamSymbols.values(),
    ];
    const query = filter.query?.trim().toLowerCase() ?? '';
    return all
      .filter((sym) => {
        if (filter.library && filter.library !== 'all' && sym.library !== filter.library) {
          return false;
        }
        if (filter.category && sym.category.toLowerCase() !== filter.category.toLowerCase()) {
          return false;
        }
        if (query) {
          const hay = `${sym.id} ${sym.name} ${sym.category} ${sym.description} ${sym.tags.join(' ')}`.toLowerCase();
          if (!hay.includes(query)) return false;
        }
        return true;
      })
      .map((s) => structuredClone(s));
  }

  get(symbolId: string): SymbolDefinition | null {
    const found =
      CUPERTINO_SYMBOLS.find((s) => s.id === symbolId) ??
      MATERIAL_SYMBOLS.find((s) => s.id === symbolId) ??
      this.teamSymbols.get(symbolId) ??
      null;
    return found ? structuredClone(found) : null;
  }

  listCategories(library?: SymbolLibraryKind | 'all'): string[] {
    const set = new Set<string>();
    for (const sym of this.list({ library })) {
      set.add(sym.category);
    }
    return Array.from(set).sort();
  }
}

export function generateSymbolReplacementSnippet(
  symbol: SymbolDefinition,
  opts: { target?: ReplacementCodeTarget; targetNodeTestId?: string | null } = {}
): string {
  const target: ReplacementCodeTarget =
    opts.target ?? (symbol.library === 'material' ? 'react-native' : 'swiftui');
  const testIdComment = opts.targetNodeTestId ? ` // replaces #${opts.targetNodeTestId}` : '';

  if (target === 'swiftui') {
    switch (symbol.id) {
      case 'cupertino/button':
        return `Button("${symbol.scene.text ?? 'Continue'}") { /* action */ }${testIdComment}\n  .buttonStyle(.borderedProminent)\n  .controlSize(.large)`;
      case 'cupertino/switch':
        return `Toggle("${symbol.scene.accessibilityLabel ?? 'Toggle'}", isOn: $isEnabled)${testIdComment}`;
      case 'cupertino/text-field':
        return `TextField("${symbol.scene.placeholder ?? 'Enter text'}", text: $text)${testIdComment}\n  .textFieldStyle(.roundedBorder)`;
      case 'cupertino/navigation-bar':
        return `NavigationStack { content }${testIdComment}\n  .navigationTitle("${symbol.scene.children?.[1]?.text ?? 'Title'}")`;
      case 'cupertino/tab-bar':
        return `TabView {${testIdComment}\n  HomeView().tabItem { Label("Home", systemImage: "house") }\n  ExploreView().tabItem { Label("Explore", systemImage: "safari") }\n  ProfileView().tabItem { Label("Profile", systemImage: "person") }\n}`;
      case 'cupertino/sheet':
        return `.sheet(isPresented: $showSheet) {${testIdComment}\n  SheetContentView()\n    .presentationDragIndicator(.visible)\n}`;
      default:
        return `VStack(alignment: .leading, spacing: 8) {${testIdComment}\n  Text("${symbol.name}").font(.headline)\n}\n.padding(16)\n.background(Color(.systemBackground), in: RoundedRectangle(cornerRadius: 16))`;
    }
  }

  // React Native JSX snippet
  switch (symbol.id) {
    case 'cupertino/button':
    case 'material/button':
      return `<Pressable testID="${opts.targetNodeTestId ?? symbol.scene.testID ?? 'cta-btn'}" style={{ backgroundColor: '${symbol.scene.style?.backgroundColor ?? '#007AFF'}', borderRadius: ${symbol.scene.style?.borderRadius ?? 14}, height: ${symbol.height}, alignItems: 'center', justifyContent: 'center' }}>${testIdComment}\n  <Text style={{ color: '#FFFFFF', fontWeight: '600' }}>${symbol.scene.text ?? 'Continue'}</Text>\n</Pressable>`;
    case 'cupertino/switch':
    case 'material/switch':
      return `<Switch testID="${opts.targetNodeTestId ?? symbol.scene.testID ?? 'toggle'}" value={enabled} onValueChange={setEnabled} />${testIdComment}`;
    case 'cupertino/text-field':
    case 'material/text-field':
      return `<TextInput testID="${opts.targetNodeTestId ?? symbol.scene.testID ?? 'input'}" placeholder="${symbol.scene.placeholder ?? 'Enter text'}" value={value} onChangeText={setValue} style={{ height: ${symbol.height}, borderRadius: ${symbol.scene.style?.borderRadius ?? 10}, paddingHorizontal: 14 }} />${testIdComment}`;
    default:
      return `<View testID="${opts.targetNodeTestId ?? symbol.scene.testID ?? symbol.name.toLowerCase()}" style={{ width: ${symbol.width}, minHeight: ${symbol.height}, borderRadius: ${symbol.scene.style?.borderRadius ?? 16}, backgroundColor: '${symbol.scene.style?.backgroundColor ?? '#FFFFFF'}', padding: 16 }}>${testIdComment}\n  <Text style={{ fontSize: 17, fontWeight: '600' }}>${symbol.name}</Text>\n</View>`;
  }
}
