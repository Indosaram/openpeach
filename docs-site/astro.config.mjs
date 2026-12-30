import { defineConfig } from 'astro/config';
import starlight from '@astrojs/starlight';

export default defineConfig({
  site: 'https://indosaram.github.io',
  base: '/openpeach/docs',
  integrations: [
    starlight({
      title: 'OpenPeach',
      description:
        'Documentation for OpenPeach: MIT-licensed, Bun-powered zero-VM mobile UI runtime for React Native/Expo, SwiftUI, Capacitor, and Flutter.',
      favicon: '/favicon.svg',
      logo: {
        light: './src/assets/openpeach-mark-light.svg',
        dark: './src/assets/openpeach-mark-dark.svg',
        alt: 'OpenPeach',
      },
      social: [
        {
          icon: 'github',
          label: 'GitHub',
          href: 'https://github.com/Indosaram/openpeach',
        },
      ],
      components: {
        SocialIcons: './src/components/SocialIcons.astro',
      },
      customCss: ['./src/styles/custom.css'],
      expressiveCode: {
        themes: ['github-dark-default', 'github-light-default'],
        styleOverrides: {
          borderRadius: '10px',
          codeFontFamily:
            '"JetBrains Mono", ui-monospace, "SF Mono", Menlo, Consolas, monospace',
        },
      },
      editLink: {
        baseUrl: 'https://github.com/Indosaram/openpeach/edit/main/docs-site/',
      },
      sidebar: [
        {
          label: 'Getting Started',
          items: [
            { label: 'Overview', slug: 'index' },
            { label: 'Installation', slug: 'getting-started/installation' },
            { label: 'Quick Start', slug: 'getting-started/quick-start' },
          ],
        },
        {
          label: 'Guides',
          items: [
            { label: 'Supported Frameworks', slug: 'guides/frameworks' },
            { label: 'Studio (iOS in iOS & WSL2)', slug: 'guides/studio' },
            { label: 'AI Agents & MCP', slug: 'guides/ai-agents-mcp' },
            { label: 'Static Previews & CI', slug: 'guides/static-previews-ci' },
            { label: 'Hosting & Self-Hosted Workers', slug: 'guides/hosting-and-workers' },
          ],
        },
        {
          label: 'Reference',
          items: [
            { label: 'CLI Commands', slug: 'reference/cli' },
            { label: 'Architecture', slug: 'reference/architecture' },
            { label: 'Verified Benchmarks', slug: 'reference/benchmarks' },
          ],
        },
      ],
    }),
  ],
});
