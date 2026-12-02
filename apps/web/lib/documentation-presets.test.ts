import { describe, expect, it } from 'vitest';
import { derivePublishBranch, documentationPresets, documentationWorkflow, maxPublishBranchLength } from './documentation-presets';

const branches = { sourceBranch: 'release/docs', publishBranch: '560-docs/user-guide' };

describe('documentation presets', () => {
  it.each([
    ['VITEPRESS', 'VitePress', 'docs/.vitepress/dist', 'vitepress build docs'],
    ['VUEPRESS', 'VuePress', 'docs/.vuepress/dist', 'vuepress build docs'],
  ] as const)('uses the %s default static output', (framework, label, outputDirectory, command) => {
    expect(documentationPresets[framework]).toEqual({ label, outputDirectory, command });
    const workflow = documentationWorkflow({ framework, ...branches });
    expect(workflow).toContain(`DOCS_DIST: "${outputDirectory}"`);
    expect(workflow).toContain(`./node_modules/.bin/${command}`);
  });

  it('uses a stable, separate publication branch for each valid project slug', () => {
    expect(derivePublishBranch('user-guide')).toBe('560-docs/user-guide');
    expect(derivePublishBranch('a')).toBe('560-docs/a');
    expect(derivePublishBranch('a'.repeat(49))).toBe(`560-docs/${'a'.repeat(49)}`);
    expect(derivePublishBranch('product-guide')).not.toBe(derivePublishBranch('user-guide'));
    expect(() => derivePublishBranch('../unsafe')).toThrow();
    expect(() => derivePublishBranch('user-guide\n')).toThrow();
  });
});

describe('documentation workflow', () => {
  it('reserves space for the exact branch ref within the GitHub source limit', () => {
    const options = { framework: 'VITEPRESS', sourceBranch: 'main' } as const;
    const branch = 'a'.repeat(maxPublishBranchLength);
    expect(documentationWorkflow({ ...options, publishBranch: branch })).toContain('PUBLISH_REF: "refs/heads/' + branch + '"');
    expect(() => documentationWorkflow({ ...options, publishBranch: branch + 'a' })).toThrow();
  });

  it.each(['bad\nmain', 'bad\r', 'release/*', 'x/../y', 'x//y', 'dev.lock', 'HEAD', 'x/${{github.token}}'])(
    'rejects an invalid branch in either position: %j',
    branch => {
      expect(() => documentationWorkflow({ framework: 'VITEPRESS', ...branches, sourceBranch: branch })).toThrow();
      expect(() => documentationWorkflow({ framework: 'VITEPRESS', ...branches, publishBranch: branch })).toThrow();
    },
  );

  it('rejects publication to the source branch', () => {
    for (const publishBranch of ['release/docs', 'Release/Docs']) {
      expect(() => documentationWorkflow({ framework: 'VITEPRESS', ...branches, publishBranch })).toThrow();
    }
  });

  it('isolates lockfile builds from the job writing the generated site branch', () => {
    const workflow = documentationWorkflow({ framework: 'VITEPRESS', ...branches });
    const [build, publish] = workflow.split('\n  publish:');
    expect(build).toContain('      - "release/docs"');
    expect(build).toContain('contents: read');
    expect(build).toContain('persist-credentials: false');
    expect(build).toContain('package-lock.json');
    expect(build).toContain('npm ci');
    expect(build).toContain('pnpm-lock.yaml');
    expect(build).toContain('packageManager');
    expect(build).toContain('pnpm install --frozen-lockfile');
    expect(build).toContain('>> "$GITHUB_OUTPUT"');
    expect(build).toContain('actions/upload-artifact@');
    expect(build).not.toContain('contents: write');
    expect(publish).toContain('needs: build');
    expect(publish).toContain('contents: write');
    expect(publish).toContain('actions/download-artifact@');
    expect(publish).toContain('artifact-ids: ${{ needs.build.outputs.artifact_id }}');
    expect(publish).toContain('git ls-remote --exit-code --heads origin "$SOURCE_REF"');
    expect(publish).toContain('git push origin "HEAD:$PUBLISH_REF"');
    expect(publish).not.toContain('git push --force');
    expect(publish).not.toMatch(/npm ci|install --frozen-lockfile|\/node_modules\/\.bin\//);
    expect(workflow.match(/uses: [\w/-]+@[0-9a-f]{40}\b/g)).toHaveLength(5);
  });
});
