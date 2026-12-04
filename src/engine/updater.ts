import { openUrl } from '@tauri-apps/plugin-opener';

export const GITHUB_OWNER = 'chakridhar11';
export const GITHUB_REPO = 'AgentMissionControl';

const API_HOST = 'https://github.com';
const WEB_HOST = 'github.com';

export interface ReleaseInfo {
  tag: string;
  exeUrl: string | null;
  htmlUrl: string;
}

export function normalizeVersion(version: string): string {
  return version.replace(/^v+/i, '').trim();
}

export async function checkLatestRelease(): Promise<ReleaseInfo | null> {
  const apiUrl = `https://${API_HOST}/repos/${GITHUB_OWNER}/${GITHUB_REPO}/releases/latest`;
  const fallbackHtmlUrl = `https://${WEB_HOST}/${GITHUB_OWNER}/${GITHUB_REPO}/releases/latest`;

  const response = await fetch(apiUrl, {
    headers: {
      'User-Agent': 'AgentMissionControl',
      Accept: 'application/vnd.github+json',
    },
  });

  if (!response.ok) {
    return null;
  }

  const data = await response.json();
  const tag = normalizeVersion(data.tag_name || data.name || '');

  const exeAsset = Array.isArray(data.assets)
    ? data.assets.find(
        (asset: any) =>
          typeof asset?.name === 'string' && asset.name.toLowerCase().endsWith('.exe')
      )
    : null;

  return {
    tag,
    exeUrl: exeAsset?.browser_download_url ?? null,
    htmlUrl: data.html_url || fallbackHtmlUrl,
  };
}

export async function openUpdateDownload(release: ReleaseInfo | null): Promise<void> {
  const fallbackUrl = `https://${WEB_HOST}/${GITHUB_OWNER}/${GITHUB_REPO}/releases/latest`;
  const targetUrl = release?.exeUrl || release?.htmlUrl || fallbackUrl;
  await openUrl(targetUrl);
}