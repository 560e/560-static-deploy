export type DocumentationFramework = 'VITEPRESS' | 'VUEPRESS';

export const branchRefPrefix = 'refs/heads/';
export const maxPublishBranchLength = 255 - branchRefPrefix.length;

export const documentationPresets = {
  VITEPRESS: { label: 'VitePress', outputDirectory: 'docs/.vitepress/dist', command: 'vitepress build docs' },
  VUEPRESS: { label: 'VuePress', outputDirectory: 'docs/.vuepress/dist', command: 'vuepress build docs' },
} as const satisfies Record<DocumentationFramework, { label: string; outputDirectory: string; command: string }>;

const github = (expression: string) => '${{ ' + expression + ' }}';

function isWorkflowBranch(branch: string) {
  return branch.length <= 255 && /^[a-zA-Z0-9]/.test(branch) && !/[^a-zA-Z0-9_./-]/.test(branch)
    && branch !== 'HEAD' && !branch.includes('..')
    && branch.split('/').every(part => part && !part.startsWith('.') && !part.endsWith('.') && !part.endsWith('.lock'));
}

export function derivePublishBranch(slug: string) {
  const branch = `560-docs/${slug}`;
  if (!/^[a-z0-9](?:[a-z0-9-]{0,47}[a-z0-9])?$/.test(slug) || !isWorkflowBranch(branch)) {
    throw new Error('项目标识无效');
  }
  return branch;
}

const checkStaticAssets = String.raw`          if [[ ! -d "$SITE_DIRECTORY" || "$(realpath "$SITE_DIRECTORY")" != "$SITE_DIRECTORY" || ! -s "$SITE_DIRECTORY/index.html" ]]; then
            echo '::error::Expected a generated site with index.html at the root.'
            exit 1
          fi
          unsafe="$(find "$SITE_DIRECTORY" -mindepth 1 \( \
            ! -type f ! -type d -o -name '.*' ! -name '.well-known' \
            -o -iname 'functions' -o -iname 'node_modules' -o -iname 'cgi-bin' \
            -o -iname '_worker.js' -o -iname '_routes.json' -o -iname '_headers' -o -iname '_redirects' \
            -o -iname 'edgeone.json' -o -iname 'wrangler.*' -o -iname 'package.json' -o -iname 'package-lock.json' \
            -o -iname 'pnpm-lock.yaml' -o -iname 'yarn.lock' -o -iname 'dockerfile' -o -iname 'id_rsa' \
            -o -iname 'id_ed25519' -o -iname 'credentials' -o -iname 'credentials.json' \
            -o -iname '*.pem' -o -iname '*.key' \) -print -quit)"
          if [[ -n "$unsafe" ]]; then
            echo '::error::Build output contains a link, configuration file, or other unsupported entry.'
            exit 1
          fi`;

export function documentationWorkflow({
  framework, sourceBranch, publishBranch,
}: {
  framework: DocumentationFramework;
  sourceBranch: string;
  publishBranch: string;
}): string {
  if (!isWorkflowBranch(sourceBranch) || !isWorkflowBranch(publishBranch) || publishBranch.length > maxPublishBranchLength
    || sourceBranch.toLowerCase() === publishBranch.toLowerCase()) {
    throw new Error('源码分支和产物分支必须是不同的有效 Git 分支');
  }

  const preset = documentationPresets[framework];
  const publishDirectory = `${github('runner.temp')}/documentation-site`;
  return String.raw`# Keep the framework and lockfile at the repository root, with source pages under docs/.
# npm uses package-lock.json. pnpm also requires an exact packageManager entry in package.json.
# The output branch is created on first success. Use a branch reserved for this workflow.
name: Publish ${preset.label} documentation

on:
  push:
    branches:
      - "${sourceBranch}"
  workflow_dispatch:

permissions:
  contents: read

concurrency:
  group: "560-docs-${publishBranch}"
  cancel-in-progress: false

env:
  SOURCE_REF: "${branchRefPrefix}${sourceBranch}"
  PUBLISH_REF: "${branchRefPrefix}${publishBranch}"
  PUBLISH_BRANCH: "${publishBranch}"
  DOCS_DIST: "${preset.outputDirectory}"

jobs:
  build:
    if: github.ref == 'refs/heads/${sourceBranch}' && (github.event_name != 'push' || !github.event.deleted)
    runs-on: ubuntu-24.04
    timeout-minutes: 20
    outputs:
      artifact_id: ${github('steps.artifact.outputs.artifact-id')}
    steps:
      - name: Verify source ref
        shell: bash
        run: |
          [[ "$GITHUB_REF" == "$SOURCE_REF" && "$GITHUB_SHA" =~ ^[0-9a-f]{40}$ ]]
          git check-ref-format "$SOURCE_REF"
          git check-ref-format "$PUBLISH_REF"
          [[ "$SOURCE_REF" != "$PUBLISH_REF" ]]
      - uses: actions/checkout@de0fac2e4500dabe0009e67214ff5f5447ce83dd # v6.0.2
        with:
          ref: ${github('github.sha')}
          persist-credentials: false
      - uses: actions/setup-node@53b83947a5a98c8d113130e565377fae1a50d02f # v6.3.0
        with:
          node-version: "24.14.0"
          package-manager-cache: false
      - name: Detect package manager
        id: package_manager
        shell: bash
        run: |
          node --input-type=commonjs >> "$GITHUB_OUTPUT" <<'NODE'
          const { existsSync, readFileSync } = require('node:fs');
          const { packageManager = '' } = JSON.parse(readFileSync('package.json', 'utf8'));
          if (typeof packageManager === 'string' && /^pnpm@\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(packageManager)
              && existsSync('pnpm-lock.yaml')) {
            console.log('manager=pnpm');
          } else if ((!packageManager && !existsSync('pnpm-lock.yaml') ||
              typeof packageManager === 'string' && packageManager.startsWith('npm@'))
              && existsSync('package-lock.json')) {
            console.log('manager=npm');
          } else {
            console.error('Commit package-lock.json for npm, or pnpm-lock.yaml and an exact pnpm packageManager value for pnpm.');
            process.exit(1);
          }
          NODE
      - uses: pnpm/action-setup@fc06bc1257f339d1d5d8b3a19a8cae5388b55320 # v4.4.0
        if: steps.package_manager.outputs.manager == 'pnpm'
      - name: Install and build
        shell: bash
        env:
          DOCS_PACKAGE_MANAGER: ${github('steps.package_manager.outputs.manager')}
        run: |
          case "$DOCS_PACKAGE_MANAGER" in
            npm) npm ci ;;
            pnpm) pnpm install --frozen-lockfile ;;
            *) exit 1 ;;
          esac
          ./node_modules/.bin/${preset.command}
      - name: Check static assets
        shell: bash
        env:
          SITE_DIRECTORY: ${github('github.workspace')}/${preset.outputDirectory}
        run: |
${checkStaticAssets}
      - uses: actions/upload-artifact@b7c566a772e6b6bfb58ed0dc250532a479d7789f # v6.0.0
        id: artifact
        with:
          name: documentation-site-${github('github.run_attempt')}
          path: ${github('env.DOCS_DIST')}
          if-no-files-found: error
          include-hidden-files: true

  publish:
    needs: build
    runs-on: ubuntu-24.04
    timeout-minutes: 10
    permissions:
      contents: write
    steps:
      - name: Verify build artifact
        shell: bash
        env:
          ARTIFACT_ID: ${github('needs.build.outputs.artifact_id')}
        run: '[[ "$ARTIFACT_ID" =~ ^[0-9]+$ ]]'
      - uses: actions/download-artifact@37930b1c2abaa49bbe596cd826c3c89aef350131 # v7.0.0
        with:
          artifact-ids: ${github('needs.build.outputs.artifact_id')}
          path: ${publishDirectory}
      - name: Check static assets
        shell: bash
        env:
          SITE_DIRECTORY: ${publishDirectory}
        run: |
${checkStaticAssets}
      - name: Publish generated files
        shell: bash
        env:
          SITE_DIRECTORY: ${publishDirectory}
          REPOSITORY_TOKEN: ${github('github.token')}
          GIT_TERMINAL_PROMPT: '0'
        run: |
          [[ "$GITHUB_REF" == "$SOURCE_REF" && "$GITHUB_SHA" =~ ^[0-9a-f]{40}$ ]]
          git check-ref-format "$SOURCE_REF"
          git check-ref-format "$PUBLISH_REF"
          [[ "$SOURCE_REF" != "$PUBLISH_REF" ]]

          cd "$SITE_DIRECTORY"
          git init -q --initial-branch="$PUBLISH_BRANCH"
          git remote add origin "$GITHUB_SERVER_URL/$GITHUB_REPOSITORY.git"
          authorization="$(printf 'x-access-token:%s' "$REPOSITORY_TOKEN" | base64 -w0)"
          printf '::add-mask::%s\n' "$authorization"
          export GIT_CONFIG_COUNT=2
          export GIT_CONFIG_KEY_0="http.$GITHUB_SERVER_URL/.extraheader"
          export GIT_CONFIG_VALUE_0="AUTHORIZATION: basic $authorization"
          export GIT_CONFIG_KEY_1=core.hooksPath
          export GIT_CONFIG_VALUE_1=/dev/null

          if published_ref="$(git ls-remote --exit-code --heads origin "$PUBLISH_REF")"; then
            git fetch --quiet --no-tags --depth=1 origin "$PUBLISH_REF"
            published_sha="$(git rev-parse --verify 'FETCH_HEAD^{commit}')"
            published_source="$(git show -s --format='%(trailers:key=560-Documentation-Source,valueonly)' "$published_sha")"
            if [[ "$published_ref" != "$published_sha"$'\t'"$PUBLISH_REF" || "$published_source" != "$SOURCE_REF" ]]; then
              echo '::error::The publication branch changed or belongs to another source. Check the branch before retrying.'
              exit 1
            fi
            git update-ref HEAD "$published_sha"
          else
            status=$?
            [[ "$status" -eq 2 ]] || exit "$status"
          fi

          source_head="$(git ls-remote --exit-code --heads origin "$SOURCE_REF")"
          if [[ "$source_head" != "$GITHUB_SHA"$'\t'"$SOURCE_REF" ]]; then
            echo '::error::The source branch has moved since this run. Publish from its current commit.'
            exit 1
          fi
          # The index starts empty so assets removed by a new build are removed from the branch.
          git add --force -- .
          if git diff --cached --quiet; then
            echo 'The generated site is already current.'
            exit 0
          fi
          git -c user.name=github-actions[bot] -c user.email=41898282+github-actions[bot]@users.noreply.github.com \
            commit --quiet -m 'Publish documentation' \
            -m "$(printf '560-Documentation-Source: %s\n560-Documentation-Commit: %s' "$SOURCE_REF" "$GITHUB_SHA")"
          git push origin "HEAD:$PUBLISH_REF"
`;
}
