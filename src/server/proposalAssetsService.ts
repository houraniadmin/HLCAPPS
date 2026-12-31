import fs from 'node:fs/promises';
import path from 'node:path';
import {
  downloadFileFromSharePointPath,
  listSharePointFolderChildren,
} from './sharePointGraphAdapter.ts';

export const DEFAULT_PROPOSAL_ASSETS_SP_FOLDER =
  'Proposal Templates & Toolkit/Precedent Proposals/Assets-Do Not Touch';

const LOCAL_CONTACT_CARDS_DIR = 'public/assets/contact-cards';
const LOCAL_TEMPLATES_DIR = 'public/assets/proposals/templates';

export interface SharePointProposalAssetItem {
  id: string;
  name: string;
  kind: 'contact_card' | 'template' | 'image' | 'other';
  drivePath: string;
  sizeBytes: number;
  webUrl?: string;
  mimeType?: string;
  lastModifiedDateTime?: string;
}

export interface SharePointAssetsManifest {
  ok: boolean;
  folderPath: string;
  contactCards: SharePointProposalAssetItem[];
  templates: SharePointProposalAssetItem[];
  otherImages: SharePointProposalAssetItem[];
  fetchedAt: string;
  error?: string;
}

const MANIFEST_TTL_MS = 10 * 60 * 1000;
const IMAGE_TTL_MS = 30 * 60 * 1000;
const TEMPLATE_TTL_MS = 20 * 60 * 1000;

let cachedManifest: { expiresAt: number; value: SharePointAssetsManifest } | null = null;
const cachedImageData = new Map<string, { expiresAt: number; dataUri: string; ext: string; name: string }>();
const cachedTemplateData = new Map<string, { expiresAt: number; buffer: Buffer; fileName: string; source: 'sharepoint' | 'local' }>();

function slugifyToken(raw: string): string {
  return String(raw || '')
    .toLowerCase()
    .replace(/\.[a-z0-9]+$/i, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function classifyAsset(fileName: string, folderPath: string): SharePointProposalAssetItem['kind'] {
  const lower = fileName.toLowerCase();
  const folderLower = folderPath.toLowerCase();
  if (lower.endsWith('.pptx') || lower.endsWith('.potx')) return 'template';
  const isImg =
    lower.endsWith('.png') ||
    lower.endsWith('.jpg') ||
    lower.endsWith('.jpeg') ||
    lower.endsWith('.webp');
  if (isImg) {
    if (
      folderLower.includes('contact') ||
      folderLower.includes('card') ||
      folderLower.includes('partner') ||
      folderLower.includes('bio')
    ) {
      return 'contact_card';
    }
    // Images placed directly in Assets-Do Not Touch are typically contact cards unless labeled cover/bg/logo
    if (
      lower.includes('cover') ||
      lower.includes('logo') ||
      lower.includes('banner') ||
      lower.includes('background') ||
      lower.includes('divider')
    ) {
      return 'image';
    }
    return 'contact_card';
  }
  return 'other';
}

export function matchPartnerNameToAsset(
  partnerName: string,
  candidates: SharePointProposalAssetItem[]
): SharePointProposalAssetItem | null {
  const targetNorm = slugifyToken(partnerName);
  if (!targetNorm) return null;
  const targetTokens = targetNorm.split(' ').filter((t) => t.length >= 2);
  if (targetTokens.length === 0) return null;

  // 1. Exact normalized match (e.g., "anas akel" === "anas akel")
  for (const item of candidates) {
    if (slugifyToken(item.name) === targetNorm) return item;
  }

  // 2. All partner name tokens appear in the asset filename (e.g., "anas-akel-card.png")
  for (const item of candidates) {
    const fileNorm = slugifyToken(item.name);
    const fileTokens = new Set(fileNorm.split(' ').filter(Boolean));
    if (targetTokens.every((tok) => fileTokens.has(tok))) return item;
  }

  // 3. Substring match on compact alphanumeric string
  const targetCompact = targetTokens.join('');
  for (const item of candidates) {
    const fileCompact = slugifyToken(item.name).replace(/\s+/g, '');
    if (fileCompact && (fileCompact.includes(targetCompact) || targetCompact.includes(fileCompact))) {
      if (Math.min(fileCompact.length, targetCompact.length) >= 6) return item;
    }
  }
  return null;
}

export async function listSharePointProposalAssets(opts?: {
  folderPath?: string;
  forceRefresh?: boolean;
}): Promise<SharePointAssetsManifest> {
  const rootFolder = (opts?.folderPath || DEFAULT_PROPOSAL_ASSETS_SP_FOLDER).replace(/^\/+|\/+$/g, '');
  const now = Date.now();

  if (!opts?.forceRefresh && cachedManifest && cachedManifest.value.folderPath === rootFolder && cachedManifest.expiresAt > now) {
    return cachedManifest.value;
  }

  const contactCards: SharePointProposalAssetItem[] = [];
  const templates: SharePointProposalAssetItem[] = [];
  const otherImages: SharePointProposalAssetItem[] = [];
  const visited = new Set<string>();
  const queue: Array<{ path: string; depth: number }> = [{ path: rootFolder, depth: 0 }];

  let rootError: string | undefined;
  let scannedCount = 0;

  while (queue.length > 0 && scannedCount < 12) {
    const current = queue.shift()!;
    if (visited.has(current.path)) continue;
    visited.add(current.path);
    scannedCount += 1;

    const res = await listSharePointFolderChildren(current.path, { fromDriveRoot: true });
    if (!res.ok) {
      if (current.depth === 0) {
        rootError = res.error || 'Could not read SharePoint assets folder.';
        break;
      }
      continue;
    }

    for (const item of res.items) {
      const childDrivePath = `${current.path}/${item.name}`.replace(/^\/+|\/+$/g, '');
      if (item.isFolder) {
        if (current.depth < 2) {
          queue.push({ path: childDrivePath, depth: current.depth + 1 });
        }
        continue;
      }
      const kind = classifyAsset(item.name, current.path);
      const mapped: SharePointProposalAssetItem = {
        id: item.id,
        name: item.name,
        kind,
        drivePath: childDrivePath,
        sizeBytes: item.sizeBytes,
        webUrl: item.webUrl,
        mimeType: item.mimeType,
        lastModifiedDateTime: item.lastModifiedDateTime,
      };
      if (kind === 'contact_card') contactCards.push(mapped);
      else if (kind === 'template') templates.push(mapped);
      else if (kind === 'image') otherImages.push(mapped);
    }
  }

  const manifest: SharePointAssetsManifest = {
    ok: !rootError,
    folderPath: rootFolder,
    contactCards: contactCards.sort((a, b) => a.name.localeCompare(b.name)),
    templates: templates.sort((a, b) => a.name.localeCompare(b.name)),
    otherImages: otherImages.sort((a, b) => a.name.localeCompare(b.name)),
    fetchedAt: new Date().toISOString(),
    error: rootError,
  };

  if (manifest.ok) {
    cachedManifest = { expiresAt: now + MANIFEST_TTL_MS, value: manifest };
  }
  return manifest;
}

async function listLocalAssetsByKind(): Promise<{
  contactCards: SharePointProposalAssetItem[];
  templates: SharePointProposalAssetItem[];
}> {
  const contactCards: SharePointProposalAssetItem[] = [];
  const templates: SharePointProposalAssetItem[] = [];

  try {
    const dir = path.resolve(process.cwd(), LOCAL_CONTACT_CARDS_DIR);
    const entries = await fs.readdir(dir, { withFileTypes: true });
    for (const ent of entries) {
      if (!ent.isFile()) continue;
      const lower = ent.name.toLowerCase();
      if (!/\.(png|jpg|jpeg|webp)$/i.test(lower)) continue;
      const st = await fs.stat(path.join(dir, ent.name));
      contactCards.push({
        id: `local-card:${ent.name}`,
        name: ent.name,
        kind: 'contact_card',
        drivePath: `${LOCAL_CONTACT_CARDS_DIR}/${ent.name}`,
        sizeBytes: st.size,
        mimeType: lower.endsWith('.jpg') || lower.endsWith('.jpeg') ? 'image/jpeg' : lower.endsWith('.webp') ? 'image/webp' : 'image/png',
      });
    }
  } catch {
    // local folder absent
  }

  try {
    const dir = path.resolve(process.cwd(), LOCAL_TEMPLATES_DIR);
    const entries = await fs.readdir(dir, { withFileTypes: true });
    for (const ent of entries) {
      if (!ent.isFile()) continue;
      if (!ent.name.toLowerCase().endsWith('.pptx')) continue;
      const st = await fs.stat(path.join(dir, ent.name));
      templates.push({
        id: `local-tpl:${ent.name}`,
        name: ent.name,
        kind: 'template',
        drivePath: `${LOCAL_TEMPLATES_DIR}/${ent.name}`,
        sizeBytes: st.size,
        mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
      });
    }
  } catch {
    // local folder absent
  }

  return {
    contactCards: contactCards.sort((a, b) => a.name.localeCompare(b.name)),
    templates: templates.sort((a, b) => a.name.localeCompare(b.name)),
  };
}

export async function listLocalProposalAssetsManifest(): Promise<SharePointAssetsManifest> {
  const local = await listLocalAssetsByKind();
  return {
    ok: local.contactCards.length > 0 || local.templates.length > 0,
    folderPath: 'public/assets (app assets)',
    contactCards: local.contactCards,
    templates: local.templates,
    otherImages: [],
    fetchedAt: new Date().toISOString(),
  };
}

export async function fetchPartnerContactCardDataUri(
  partnerName: string,
  manifest?: SharePointAssetsManifest
): Promise<{ dataUri: string; fileName: string } | null> {
  const now = Date.now();

  // 1. Always check bundled app assets in public/assets/contact-cards/ first!
  const localAssets = await listLocalAssetsByKind();
  if (localAssets.contactCards.length > 0) {
    const localMatch = matchPartnerNameToAsset(partnerName, localAssets.contactCards);
    if (localMatch) {
      const cachedLocal = cachedImageData.get(localMatch.drivePath);
      if (cachedLocal && cachedLocal.expiresAt > now) {
        return { dataUri: cachedLocal.dataUri, fileName: cachedLocal.name };
      }
      try {
        const fullPath = path.resolve(process.cwd(), localMatch.drivePath);
        const buf = await fs.readFile(fullPath);
        if (buf.length > 0) {
          const lower = localMatch.name.toLowerCase();
          const mime =
            lower.endsWith('.jpg') || lower.endsWith('.jpeg')
              ? 'image/jpeg'
              : lower.endsWith('.webp')
                ? 'image/webp'
                : 'image/png';
          const ext = mime === 'image/jpeg' ? 'jpg' : mime === 'image/webp' ? 'webp' : 'png';
          const dataUri = `data:${mime};base64,${buf.toString('base64')}`;
          cachedImageData.set(localMatch.drivePath, {
            expiresAt: now + IMAGE_TTL_MS,
            dataUri,
            ext,
            name: localMatch.name,
          });
          return { dataUri, fileName: localMatch.name };
        }
      } catch {
        // fall through to SharePoint
      }
    }
  }

  // 2. Optional fallback to SharePoint Assets-Do Not Touch if not present locally
  const activeManifest = manifest ?? (await listSharePointProposalAssets().catch(() => null));
  if (!activeManifest || !activeManifest.ok || activeManifest.contactCards.length === 0) return null;

  const matched = matchPartnerNameToAsset(partnerName, activeManifest.contactCards);
  if (!matched || matched.drivePath.startsWith('public/assets/')) return null;

  const cached = cachedImageData.get(matched.drivePath);
  if (cached && cached.expiresAt > now) {
    return { dataUri: cached.dataUri, fileName: cached.name };
  }

  const dl = await downloadFileFromSharePointPath(matched.drivePath, { maxBytes: 12 * 1024 * 1024 });
  if (!dl.ok || !dl.buffer || dl.buffer.length === 0) return null;

  const lower = matched.name.toLowerCase();
  const mime =
    lower.endsWith('.jpg') || lower.endsWith('.jpeg')
      ? 'image/jpeg'
      : lower.endsWith('.webp')
        ? 'image/webp'
        : 'image/png';
  const ext = mime === 'image/jpeg' ? 'jpg' : mime === 'image/webp' ? 'webp' : 'png';
  const dataUri = `data:${mime};base64,${dl.buffer.toString('base64')}`;

  cachedImageData.set(matched.drivePath, {
    expiresAt: now + IMAGE_TTL_MS,
    dataUri,
    ext,
    name: matched.name,
  });

  return { dataUri, fileName: matched.name };
}

function matchTemplateAsset(
  format: 'short' | 'mid',
  templates: SharePointProposalAssetItem[]
): SharePointProposalAssetItem | null {
  const pptxList = templates.filter((t) => t.name.toLowerCase().endsWith('.pptx'));
  if (pptxList.length === 0) return null;
  if (format === 'short') {
    return (
      pptxList.find((t) => t.name.toLowerCase().includes('short')) ??
      pptxList.find((t) => !t.name.toLowerCase().includes('mid') && !t.name.toLowerCase().includes('long')) ??
      null
    );
  }
  return (
    pptxList.find((t) => t.name.toLowerCase().includes('mid')) ??
    pptxList.find((t) => t.name.toLowerCase().includes('optional')) ??
    null
  );
}

export async function fetchProposalTemplateBuffer(
  format: 'short' | 'mid',
  manifest?: SharePointAssetsManifest
): Promise<{ buffer: Buffer; fileName: string; source: 'sharepoint' | 'local' } | null> {
  const now = Date.now();
  const cacheKey = `tpl:${format}`;
  const existingCache = cachedTemplateData.get(cacheKey);
  if (existingCache && existingCache.expiresAt > now && existingCache.buffer.length > 0) {
    return { buffer: existingCache.buffer, fileName: existingCache.fileName, source: existingCache.source };
  }

  // 1. Always use bundled app asset templates in public/assets/proposals/templates/ first (per spec!)
  const candidates =
    format === 'mid'
      ? [
          'public/assets/proposals/templates/mid_form_template_optional_services.pptx',
          'public/assets/proposals/templates/mid_form_template_bios_updated-1.pptx',
          'public/assets/proposals/templates/mid_form_template_bios_updated.pptx',
          'public/assets/proposals/templates/mid_form_template.pptx',
        ]
      : ['public/assets/proposals/templates/short_form_template.pptx'];

  for (const relPath of candidates) {
    try {
      const fullPath = path.resolve(process.cwd(), relPath);
      const buf = await fs.readFile(fullPath);
      if (buf.length > 0) {
        const fileName = path.basename(fullPath);
        cachedTemplateData.set(cacheKey, {
          expiresAt: now + TEMPLATE_TTL_MS,
          buffer: buf,
          fileName,
          source: 'local',
        });
        return { buffer: buf, fileName, source: 'local' };
      }
    } catch {
      // try next candidate
    }
  }

  // 2. Fallback to SharePoint Assets-Do Not Touch only if local template file is missing
  try {
    const activeManifest = manifest ?? (await listSharePointProposalAssets());
    if (activeManifest.ok && activeManifest.templates.length > 0) {
      const matched = matchTemplateAsset(format, activeManifest.templates);
      if (matched) {
        const dl = await downloadFileFromSharePointPath(matched.drivePath, { maxBytes: 50 * 1024 * 1024 });
        if (dl.ok && dl.buffer && dl.buffer.length > 0) {
          cachedTemplateData.set(cacheKey, {
            expiresAt: now + TEMPLATE_TTL_MS,
            buffer: dl.buffer,
            fileName: matched.name,
            source: 'sharepoint',
          });
          return { buffer: dl.buffer, fileName: matched.name, source: 'sharepoint' };
        }
      }
    }
  } catch {
    // non-fatal
  }

  return null;
}

