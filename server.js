// ====================================================================
//  粒子音乐可视化播放器 — Server v2
//  - 网易云搜索 / 歌曲URL / 封面/音频代理
//  - 扫码登录 (login_qr_*) + cookie 持久化 (./.cookie)
//  - 试听检测 (freeTrialInfo) + 全 quality 探测
//  - 所有受保护 API 都会带上已登录用户的 cookie
// ====================================================================
const {
  search,
  cloudsearch,
  song_detail,
  song_url,
  song_url_v1,
  login_qr_key,
  login_qr_create,
  login_qr_check,
  login_status,
  vip_info,
  vip_info_v2,
  logout,
  user_account,
  user_playlist,
  comment_music,
  album,
  artist_detail,
  artist_top_song,
  artist_songs,
  like: like_song,
  likelist,
  song_like_check,
  album_sub,
  album_sublist,
  playlist_subscribe,
  comment,
  comment_like,
  scrobble,
  listen_data_total,
  playlist_tracks,
  playlist_track_add,
  playlist_create,
  playlist_detail,
  playlist_track_all,
  personalized,
  recommend_resource,
  recommend_songs,
  dj_detail,
  dj_program,
  dj_hot,
  dj_sublist,
  user_audio,
  dj_paygift,
  record_recent_voice,
  sati_resource_sub_list,
  lyric,
  lyric_new,
  simi_song,
} = require('NeteaseCloudMusicApi');
const neteaseLibrary = require('./netease-library-adapter');
const http = require('http');
const https = require('https');
const fs   = require('fs');
const path = require('path');
const crypto = require('crypto');
const tls = require('tls');
const { fileURLToPath } = require('url');
const { analyzePodcastDjStream, analyzePodcastDjIntro } = require('./dj-analyzer');
const { TrackDecryptor } = require('./qishui-audio-decryptor/track-decryptor');
const {
  normalizeQQVipPayload: normalizeQQVipPayloadStrict,
  resolveQQVipFromProbes,
  qqVipSessionCacheKey,
  qqVipCacheTtlMs,
  qqVipEntitlementRights,
  preserveQQVipStalePositive,
  qqVipObjectLooksExpired: qqVipObjectLooksExpiredStrict,
} = require('./qq-vip-api');
const {
  handleKugouSearch,
  handleKugouSongUrl,
  handleKugouLyric,
  handleKugouGuessLike,
  handleKugouUserPlaylists,
  handleKugouPlaylistTracks,
  handleKugouSingerInfo,
  handleKugouAlbumInfo,
  handleKugouLikeCheck,
  handleKugouLikeToggle,
  handleKugouPlaylistAddSong,
  getKugouLoginInfo,
  normalizeKugouCookieInput,
  clearKugouSessionCaches,
  kugouCookieHasPlayback,
  kugouCookieHasLogin,
  kugouCookieUserId,
  extractKugouAuth,
  kugouAudioReferer,
} = require('./kugou-api');
const qqLibrary = require('./qq-library-adapter');
const qishuiLibrary = require('./qishui-library-adapter');
const kugouLibrary = require('./kugou-library-adapter');
const {
  getQishuiStatus,
  handleQishuiStatus,
  normalizeQishuiCookieInput,
  qishuiCookieHasLogin,
  clearQishuiAccessToken,
  handleQishuiSearch,
  handleQishuiFeed,
  handleQishuiUserPlaylists,
  handleQishuiPlaylistTracks,
  handleQishuiCheckTracksLiked,
  handleQishuiSetTrackLiked,
  handleQishuiSetPlaylistCollected,
  handleQishuiPlaylistAddSong,
  handleQishuiSetAlbumCollected,
  handleQishuiReportRecentlyPlayed,
  handleQishuiComments,
  handleQishuiCreateComment,
  handleQishuiLyric,
  handleQishuiSongUrl,
} = require('./qishui-api');
const qishuiQrLogin = require('./qishui-qr-login');
const {
  getSpotifyConfig,
  clearSpotifyToken,
  saveSpotifyConfig,
  handleSpotifyStatus,
  handleSpotifySearch,
  handleSpotifyRecommendations,
  handleSpotifyUserPlaylists,
  handleSpotifyPlaylistTracks,
  handleSpotifyAlbumDetail,
  handleSpotifyLibraryCheck,
  handleSpotifyLibrarySet,
  handleSpotifyPlaylistAddSong,
  handleSpotifyCreatePlaylist,
  handleSpotifySongUrl,
  handleSpotifyLyric,
  spotifyUserGet,
  spotifyErrorDetails,
} = require('./spotify-api');
const spotifyLibrary = require('./spotify-library-adapter');
const { createSpotifyLibraryCache, createThrottle } = require('./desktop/spotify-library-cache');
// 艺人元数据（头像/名称/简介）磁盘缓存：QQ/酷狗列表要为每个艺人单独请求详情补头像，
// 无缓存时 QQ 7.9s、酷狗 2.2s，且每次打开重来。
const { createArtistMetaCache } = require('./desktop/artist-meta-cache');
const artistMetaCache = createArtistMetaCache();
const {
  clearAppleToken,
  handleAppleSongUrl,
  handleAppleLyric,
} = require('./apple-music-api');
const { handleAppleAccountStatusWeb, handleAppleUserPlaylistsWeb, handleApplePlaylistTracksWeb, handleAppleAlbumDetailWeb, handleAppleLibraryAlbums, handleAppleLibraryAlbumTracksWeb, syncLibraryIndex, readLibrarySongs, readLibraryAlbums, libraryIndexState, resolveLibraryArtists, getArtistDetail, handleApplePlaylistTracksAllWeb, resolveArtistWiki, resolveArtistWikiAsync, getArtistWiki, getNeteaseAvatar, fetchNeteaseBioById, warmNetease, getWikiDiag, rebuildAlbumTracks, albumNotesFor } = require('./desktop/apple-music-web-reads-api');
// 动态专辑封面需要直接读 catalog（带 extend=editorialVideo）—— reads-api 不暴露 getCatalog
const appleWebApi = require('./desktop/apple-music-web-api');
const {
  appendCuefieldFeedback,
  readCuefieldFeedbackStats,
} = require('./cuefield/feedback-log');
const { planCuefieldTransitionFromCache } = require('./cuefield/mineradio-bridge');

// 维基简介统一出参形状：只有 status==='ok' 才给正文，其余一律 null（前端不显示）。
// 放在模块作用域：放进请求处理器会在每次请求重复声明。
function wikiPayload(rec) {
  if (!rec || rec.status !== 'ok' || !rec.extract) return null;
  return {
    extract: rec.extract,
    title: rec.title || '',
    url: rec.url || '',
    description: rec.description || '',
    lang: rec.lang || '',
    // 来源如实取记录自身（维基 / 国内源），不写死
    source: rec.source || 'Wikipedia',
    neteaseArtistId: rec.neteaseArtistId || '',
  };
}

// 当前简介的语言（供前端判断是否需要改用中文重取）
function wikiLangOf(rec) {
  return (rec && rec.status === 'ok' && rec.lang) ? String(rec.lang) : '';
}

const PORT = process.env.PORT || 3000;
const HOST = process.env.HOST || '0.0.0.0';
const LOGIN_EASTER_EGG_GATE_FILE = String(process.env.MINERADIO_LOGIN_EASTER_EGG_GATE_FILE || '');
const LOGIN_EASTER_EGG_GATE_VERSION = String(process.env.MINERADIO_LOGIN_EASTER_EGG_GATE_VERSION || 'world-peace-v1');
const LOGIN_EASTER_EGG_PROTECTED_ROUTES = new Set([
  '/api/login/cookie',
  '/api/login/qr/key',
  '/api/login/qr/create',
  '/api/login/qr/check',
  '/api/qq/login/cookie',
  '/api/kugou/login/cookie',
  '/api/qishui/login/qrcode',
  '/api/qishui/login/check',
  '/api/spotify/config',
]);
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
const DEFAULT_COOKIE_FILE = path.join(__dirname, '.cookie');
const DEFAULT_QQ_COOKIE_FILE = path.join(__dirname, '.qq-cookie');
const DEFAULT_KUGOU_COOKIE_FILE = path.join(__dirname, '.kugou-cookie');
const DEFAULT_QISHUI_COOKIE_FILE = path.join(__dirname, '.qishui-cookie');
const BEATMAP_CACHE_DIR = process.env.MINERADIO_BEAT_CACHE_DIR || 'D:\\MineradioCache\\beatmaps';
const CUEFIELD_FEEDBACK_FILE = process.env.CUEFIELD_FEEDBACK_FILE || path.join(__dirname, 'data', 'cuefield-feedback.jsonl');
const LISTEN_SYNC_JOURNAL_FILE = process.env.MINERADIO_LISTEN_SYNC_FILE || path.join(__dirname, 'data', 'listen-sync-journal.json');
const LISTEN_SYNC_JOURNAL_LIMIT = 600;
const APP_PACKAGE = readPackageInfo();
const APP_VERSION = process.env.MINERADIO_VERSION || APP_PACKAGE.version || '2.1.0';
const UPDATE_CONFIG = readUpdateConfig(APP_PACKAGE);
const qishuiAudioDecryptor = new TrackDecryptor();
const qishuiAudioDecryptCache = new Map();
const QISHUI_AUDIO_DECRYPT_CACHE_MAX_BYTES = 96 * 1024 * 1024;
let qishuiAudioDecryptCacheBytes = 0;
const UPDATE_FALLBACK_NOTES = [
  '修复多行歌词与 3D 歌单架的显示层级',
  '优化更新入口与安装包获取流程',
];
const OPEN_METEO_FORECAST_URL = 'https://api.open-meteo.com/v1/forecast';
const OPEN_METEO_GEOCODE_URL = 'https://geocoding-api.open-meteo.com/v1/search';
const WEATHER_IP_LOCATION_URL = 'http://ip-api.com/json/';
const WEATHER_DEFAULT_LOCATION = {
  name: '上海',
  country: 'China',
  latitude: 31.2304,
  longitude: 121.4737,
  timezone: 'Asia/Shanghai',
};

function loadListenSyncJournal() {
  try {
    const parsed = JSON.parse(fs.readFileSync(LISTEN_SYNC_JOURNAL_FILE, 'utf8'));
    const entries = parsed && parsed.entries && typeof parsed.entries === 'object' ? parsed.entries : {};
    return { version: 1, entries };
  } catch (_) {
    return { version: 1, entries: {} };
  }
}

let listenSyncJournal = loadListenSyncJournal();

function listenSyncAccountKey(provider, credential) {
  return String(provider || '') + ':' + crypto.createHash('sha256').update(String(credential || '')).digest('hex').slice(0, 16);
}

function listenSyncJournalKey(provider, credential, sessionId) {
  return listenSyncAccountKey(provider, credential) + ':' + String(sessionId || '');
}

function persistListenSyncJournal() {
  const entries = Object.entries(listenSyncJournal.entries || {})
    .sort((a, b) => Number(b[1] && b[1].submittedAt || 0) - Number(a[1] && a[1].submittedAt || 0))
    .slice(0, LISTEN_SYNC_JOURNAL_LIMIT);
  listenSyncJournal.entries = Object.fromEntries(entries);
  const dir = path.dirname(LISTEN_SYNC_JOURNAL_FILE);
  const temp = LISTEN_SYNC_JOURNAL_FILE + '.tmp-' + process.pid;
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(temp, JSON.stringify(listenSyncJournal, null, 2), 'utf8');
  fs.renameSync(temp, LISTEN_SYNC_JOURNAL_FILE);
}

function rememberListenSyncSubmission(key, result) {
  listenSyncJournal.entries[key] = {
    provider: result.provider,
    songId: String(result.songId || ''),
    submittedAt: Date.now(),
    accountDurationSync: result.accountDurationSync || 'unsupported',
    historySynced: !!result.historySynced,
  };
  try {
    persistListenSyncJournal();
  } catch (err) {
    console.warn('[ListenSyncJournal]', err.message);
  }
}

function applySystemCertificateAuthorities() {
  try {
    if (typeof tls.getCACertificates !== 'function' || typeof tls.setDefaultCACertificates !== 'function') return;
    const bundled = tls.getCACertificates('default') || [];
    const system = tls.getCACertificates('system') || [];
    if (!system.length) return;
    const seen = new Set();
    const merged = [];
    bundled.concat(system).forEach(cert => {
      if (!cert || seen.has(cert)) return;
      seen.add(cert);
      merged.push(cert);
    });
    if (merged.length > bundled.length) tls.setDefaultCACertificates(merged);
  } catch (e) {
    console.warn('[TLS] system CA merge skipped:', e.message);
  }
}

applySystemCertificateAuthorities();

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js':   'application/javascript',
  '.css':  'text/css',
  '.json': 'application/json',
  '.png':  'image/png',
  '.jpg':  'image/jpeg',
  '.ico':  'image/x-icon',
  '.svg':  'image/svg+xml',
};

// ---------- Cookie 持久化 ----------
const COOKIE_ATTRIBUTE_NAMES = new Set(['path', 'domain', 'expires', 'max-age', 'samesite', 'secure', 'httponly']);
function collectCookiePair(picked, key, value) {
  key = String(key || '').trim();
  if (!key || COOKIE_ATTRIBUTE_NAMES.has(key.toLowerCase())) return;
  if (value === null || value === undefined) return;
  picked.set(key, String(value).trim());
}
function collectCookieInput(input, picked) {
  if (input === null || input === undefined) return;
  if (Array.isArray(input)) {
    input.forEach(item => collectCookieInput(item, picked));
    return;
  }
  if (typeof input === 'object') {
    if (input.name && Object.prototype.hasOwnProperty.call(input, 'value')) {
      collectCookiePair(picked, input.name, input.value);
      return;
    }
    Object.keys(input).forEach(key => {
      const value = input[key];
      if (value && typeof value === 'object' && Object.prototype.hasOwnProperty.call(value, 'value')) {
        collectCookiePair(picked, key, value.value);
      } else if (typeof value !== 'object') {
        collectCookiePair(picked, key, value);
      }
    });
    return;
  }
  String(input).split(/\r?\n/).forEach(line => {
    line.split(';').forEach(part => {
      const raw = String(part || '').trim();
      const idx = raw.indexOf('=');
      if (idx <= 0) return;
      collectCookiePair(picked, raw.slice(0, idx), raw.slice(idx + 1));
    });
  });
}
function normalizeCookieHeader(input) {
  const picked = new Map();
  collectCookieInput(input, picked);
  return Array.from(picked.entries())
    .filter(([key, value]) => key && value != null && String(value) !== '')
    .map(([key, value]) => `${key}=${value}`)
    .join('; ');
}
function rawCookieFallback(input) {
  if (typeof input === 'string') return input.trim();
  if (Array.isArray(input) && input.every(item => typeof item === 'string')) return input.join('; ').trim();
  return '';
}
function getCookieFile() {
  return process.env.COOKIE_FILE || DEFAULT_COOKIE_FILE;
}
function getQQCookieFile() {
  return process.env.QQ_COOKIE_FILE || DEFAULT_QQ_COOKIE_FILE;
}
function getKugouCookieFile() {
  return process.env.KUGOU_COOKIE_FILE || DEFAULT_KUGOU_COOKIE_FILE;
}
function getQishuiCookieFile() {
  return process.env.QISHUI_COOKIE_FILE || DEFAULT_QISHUI_COOKIE_FILE;
}
function readConfiguredCookieFile(file) {
  try {
    if (file && fs.existsSync(file)) return fs.readFileSync(file, 'utf8').trim();
  } catch (_) {}
  return '';
}
function writeConfiguredCookieFile(file, value) {
  try {
    if (!file) return;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, String(value || ''), 'utf8');
  } catch (_) {}
}
const configuredCookieStores = {
  netease: { file: '', value: '', getFile: getCookieFile },
  qq: { file: '', value: '', getFile: getQQCookieFile },
  kugou: { file: '', value: '', getFile: getKugouCookieFile },
  qishui: { file: '', value: '', getFile: getQishuiCookieFile },
};
function refreshConfiguredCookieStore(store, force) {
  const file = store.getFile();
  if (force || store.file !== file) {
    store.file = file;
    store.value = readConfiguredCookieFile(file);
  }
  return store.value;
}
function saveConfiguredCookieStore(store, value) {
  const file = store.getFile();
  store.file = file;
  store.value = String(value || '');
  writeConfiguredCookieFile(file, store.value);
  return store.value;
}
let userCookie = '';
function saveCookie(c) {
  userCookie = saveConfiguredCookieStore(configuredCookieStores.netease, normalizeCookieHeader(c) || rawCookieFallback(c));
  clearNeteaseLoginInfoCache();
}

let qqCookie = '';
function saveQQCookie(c) {
  qqCookie = saveConfiguredCookieStore(configuredCookieStores.qq, normalizeCookieHeader(c) || rawCookieFallback(c));
  qqVipInfoCache.clear();
  clearQQLikedPlaylistCoverCache();
}

let kugouCookie = '';
function saveKugouCookie(c) {
  kugouCookie = saveConfiguredCookieStore(configuredCookieStores.kugou, normalizeCookieHeader(c) || rawCookieFallback(c));
  clearKugouSessionCaches();
}

let qishuiCookie = '';
function saveQishuiCookie(c) {
  qishuiCookie = saveConfiguredCookieStore(configuredCookieStores.qishui, normalizeQishuiCookieInput(c) || normalizeCookieHeader(c) || rawCookieFallback(c));
}
function refreshConfiguredCookieStores(force) {
  userCookie = refreshConfiguredCookieStore(configuredCookieStores.netease, force);
  qqCookie = refreshConfiguredCookieStore(configuredCookieStores.qq, force);
  kugouCookie = refreshConfiguredCookieStore(configuredCookieStores.kugou, force);
  qishuiCookie = refreshConfiguredCookieStore(configuredCookieStores.qishui, force);
}
function refreshQQConfiguredCookieStore(force) {
  qqCookie = refreshConfiguredCookieStore(configuredCookieStores.qq, force);
  return qqCookie;
}
refreshConfiguredCookieStores(true);

function clearAllRuntimeLoginCredentials(reason) {
  userCookie = '';
  qqCookie = '';
  kugouCookie = '';
  qishuiCookie = '';
  Object.keys(configuredCookieStores).forEach((key) => {
    configuredCookieStores[key].value = '';
  });
  clearNeteaseLoginInfoCache();
  qqVipInfoCache.clear();
  clearQQLikedPlaylistCoverCache();
  clearKugouSessionCaches();
  const qishui = clearQishuiAccessToken();
  const spotify = clearSpotifyToken();
  const apple = clearAppleToken();
  return {
    ok: true,
    reason: String(reason || 'login-reset'),
    qishui: !qishui || qishui.ok !== false,
    spotify: !spotify || spotify.ok !== false,
    apple: !apple || apple.ok !== false,
  };
}

// ---------- 工具 ----------
function serveStatic(res, filePath) {
  const ext = path.extname(filePath);
  fs.readFile(filePath, (err, data) => {
    if (err) { res.writeHead(404); res.end('Not Found'); return; }
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'text/plain',
      'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate',
      'Pragma': 'no-cache',
      'Expires': '0',
    });
    res.end(data);
  });
}
// ---- 汽水艺人头像跨源补齐的缓存（**模块级**：必须跨请求存活） ----
// 教训：这些声明一度写在某个路由分支里，于是每个请求都重新建一份缓存，
// 结果永远不命中（实测 set 之后立刻 get 仍是 MISS）。路由内的状态一律放模块级。
const qishuiArtistAvatarCache = new Map();
const QISHUI_AVATAR_TTL_MS = 24 * 60 * 60 * 1000;
// 艺人列表（含跨源头像）的整体结果缓存
const qishuiArtistsResultCache = (function () {
  const map = new Map();
  const TTL = 60 * 60 * 1000;
  return {
    get: function (k) {
      const hit = map.get(String(k || ''));
      if (!hit) return null;
      if (Date.now() - hit.at > TTL) { map.delete(String(k || '')); return null; }
      return hit.payload;
    },
    set: function (k, payload) { map.set(String(k || ''), { at: Date.now(), payload: payload }); },
  };
})();

// 网易云艺人名单只在进程内取一次（按名字查头像时复用）——
// 否则每个汽水艺人都要拉一次几百条的列表，实测 12 位要 21.9 秒。
let neteaseArtistIndexCache = { at: 0, map: null };

// Apple 动态封面缓存：按 catalog 专辑 id，含负缓存（没动态封面的专辑只查一次）
const appleMotionCache = new Map();

function sendJSON(res, data, status) {
  res.writeHead(status || 200, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate',
    'Pragma': 'no-cache',
    'Expires': '0',
  });
  res.end(JSON.stringify(data));
}
function readPackageInfo() {
  try {
    const raw = fs.readFileSync(path.join(__dirname, 'package.json'), 'utf8');
    return JSON.parse(raw);
  } catch (e) {
    return {};
  }
}
function parseGitHubRepository(input) {
  const raw = String(input || '').trim();
  if (!raw) return null;
  const direct = raw.match(/^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/);
  if (direct) return { owner: direct[1], repo: direct[2].replace(/\.git$/i, '') };
  const github = raw.match(/github\.com[:/]([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?(?:[#/?].*)?$/i);
  if (github) return { owner: github[1], repo: github[2].replace(/\.git$/i, '') };
  return null;
}
function readUpdateConfig(pkg) {
  const local = (pkg && pkg.mineradio && pkg.mineradio.update) || {};
  const disabled = local.disabled === true || local.provider === 'none';
  if (disabled) {
    return {
      provider: local.provider || 'none',
      owner: '',
      repo: '',
      configured: false,
      disabled: true,
      preview: false,
      preferMirrors: false,
      mirrors: [],
      manifest: '',
    };
  }
  const repoHint = process.env.MINERADIO_UPDATE_REPOSITORY
    || process.env.GITHUB_REPOSITORY
    || local.repository
    || local.github
    || (pkg && pkg.repository && (pkg.repository.url || pkg.repository))
    || '';
  const parsed = parseGitHubRepository(repoHint) || {};
  const owner = process.env.MINERADIO_UPDATE_OWNER || local.owner || parsed.owner || '';
  const repo = process.env.MINERADIO_UPDATE_REPO || local.repo || parsed.repo || '';
  return {
    provider: local.provider || 'github',
    owner,
    repo,
    configured: !!(owner && repo),
    disabled: false,
    preview: local.preview !== false,
    preferMirrors: local.preferMirrors !== false,
    mirrors: readUpdateMirrors(local),
    manifest: process.env.MINERADIO_UPDATE_MANIFEST
      || process.env.MINERADIO_UPDATE_MANIFEST_URL
      || process.env.MINERADIO_UPDATE_MANIFEST_FILE
      || '',
  };
}
function parseUpdateMirrorList(value) {
  if (Array.isArray(value)) return value;
  return String(value || '').split(/[\n,;]/);
}
function readUpdateMirrors(local) {
  const envMirrors = process.env.MINERADIO_UPDATE_MIRRORS || process.env.MINERADIO_UPDATE_MIRROR || '';
  const raw = envMirrors
    ? parseUpdateMirrorList(envMirrors)
    : parseUpdateMirrorList(local.mirrors || local.downloadMirrors || []);
  const seen = new Set();
  const mirrors = [];
  raw.forEach(item => {
    const url = String(item || '').trim();
    if (!/^https?:\/\//i.test(url)) return;
    const key = url.replace(/\/+$/, '').toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    mirrors.push(url);
  });
  return mirrors.slice(0, 6);
}
function buildMirrorUrl(originalUrl, mirror) {
  const source = String(originalUrl || '').trim();
  const base = String(mirror || '').trim();
  if (!/^https?:\/\//i.test(source) || !/^https?:\/\//i.test(base)) return '';
  if (base.includes('{encodedUrl}')) return base.replace(/\{encodedUrl\}/g, encodeURIComponent(source));
  if (base.includes('{url}')) return base.replace(/\{url\}/g, source);
  return base.replace(/\/+$/, '/') + source;
}
function uniqueDownloadCandidates(urls, opts) {
  opts = opts || {};
  const directUrls = (Array.isArray(urls) ? urls : [urls])
    .map(url => String(url || '').trim())
    .filter(url => /^https?:\/\//i.test(url));
  const directSet = new Set(directUrls.map(url => url.toLowerCase()));
  const mirrors = opts.useMirrors === false ? [] : (UPDATE_CONFIG.mirrors || []);
  const mirrored = [];
  directUrls.forEach(source => {
    mirrors.forEach((mirror, index) => {
      const url = buildMirrorUrl(source, mirror);
      if (url) mirrored.push({
        url,
        label: '国内加速线路 ' + (index + 1),
        mirrored: true,
      });
    });
  });
  const direct = directUrls.map(url => ({
    url,
    label: directSet.has(url.toLowerCase()) ? 'GitHub 直连' : '下载线路',
    mirrored: false,
  }));
  const ordered = UPDATE_CONFIG.preferMirrors === false ? direct.concat(mirrored) : mirrored.concat(direct);
  const seen = new Set();
  return ordered.filter(item => {
    const key = item.url.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
function normalizeVersion(value) {
  return String(value || '').trim().replace(/^v/i, '').replace(/[+].*$/, '').replace(/-.+$/, '');
}
function compareVersions(a, b) {
  const aa = normalizeVersion(a).split('.').map(n => parseInt(n, 10) || 0);
  const bb = normalizeVersion(b).split('.').map(n => parseInt(n, 10) || 0);
  const len = Math.max(aa.length, bb.length, 3);
  for (let i = 0; i < len; i++) {
    const left = aa[i] || 0;
    const right = bb[i] || 0;
    if (left > right) return 1;
    if (left < right) return -1;
  }
  return 0;
}
function cleanReleaseLine(line) {
  return String(line || '')
    .replace(/^\s*#{1,6}\s*/, '')
    .replace(/^\s*[-*]\s+/, '')
    .replace(/^\s*\d+[.)]\s+/, '')
    .replace(/\*\*/g, '')
    .replace(/`/g, '')
    .trim();
}
function extractReleaseNotes(body) {
  const notes = [];
  String(body || '').split(/\r?\n/).forEach(line => {
    if (/<!--[\s\S]*?-->/i.test(line)) return;
    const text = cleanReleaseLine(line);
    if (!text) return;
    if (/^(what'?s changed|changes|changelog|full changelog|更新日志)$/i.test(text)) return;
    if (/https?:\/\//i.test(text)) return;
    if (/^(下载|网盘|夸克盘|百度(?:云|网盘)|蓝奏(?:云|网盘)|安装包)/i.test(text)) return;
    if (text.length > 72) return;
    notes.push(text);
  });
  return notes.slice(0, 4);
}
function safeExternalUpdateUrl(value) {
  const raw = String(value || '').trim();
  if (!raw || raw.length > 2048) return '';
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:') return '';
    return parsed.toString();
  } catch (_) {
    return '';
  }
}
function normalizeUpdateDownloadPages(values, fallbackLabel) {
  const source = Array.isArray(values) ? values : (values ? [values] : []);
  const seen = new Set();
  const pages = [];
  source.forEach((value, index) => {
    const item = value && typeof value === 'object' ? value : { url: value };
    const url = safeExternalUpdateUrl(item.url || item.href || item.downloadPageUrl || item.externalUrl || '');
    if (!url || seen.has(url)) return;
    const label = cleanReleaseLine(item.label || item.name || fallbackLabel || `下载线路 ${index + 1}`)
      .replace(/[<>|]/g, '')
      .slice(0, 24)
      .trim() || `下载线路 ${index + 1}`;
    seen.add(url);
    pages.push({ label, url });
  });
  return pages.slice(0, 6);
}
function extractReleaseDownloadPages(body) {
  const raw = String(body || '');
  const pages = [];
  const hiddenPattern = /<!--\s*mineradio-download-page\s*:\s*(?:([^|<>\r\n]{1,32})\s*\|\s*)?(https:\/\/[^\s<>]+)\s*-->/gi;
  let hidden = null;
  while ((hidden = hiddenPattern.exec(raw))) {
    pages.push({
      label: String(hidden[1] || '').trim(),
      url: hidden[2],
    });
  }
  if (pages.length) return normalizeUpdateDownloadPages(pages);
  const visiblePattern = /^\s*[-*]?\s*(夸克盘|百度(?:云|网盘)|蓝奏(?:云|网盘)|网盘|下载(?:地址|页面|链接)?)\s*[:：]\s*(?:\[[^\]]*]\()?(https:\/\/[^\s<>)\]]+)/gmi;
  let visible = null;
  while ((visible = visiblePattern.exec(raw))) {
    pages.push({ label: visible[1], url: visible[2] });
  }
  return normalizeUpdateDownloadPages(pages);
}
function extractReleaseDownloadPage(body) {
  const pages = extractReleaseDownloadPages(body);
  return pages.length ? pages[0].url : '';
}
function normalizeManifestUpdateInfo(data) {
  data = data || {};
  const release = data.release || {};
  const latestVersion = normalizeVersion(
    data.latestVersion
    || data.version
    || release.version
    || release.tagName
    || release.tag_name
    || release.name
    || APP_VERSION
  ) || APP_VERSION;
  const htmlUrl = safeExternalUpdateUrl(release.htmlUrl || release.html_url || data.htmlUrl || '');
  const legacyExternalUrl = safeExternalUpdateUrl(
    release.downloadPageUrl
    || release.externalUrl
    || data.downloadPageUrl
    || data.externalUrl
    || release.downloadUrl
    || data.downloadUrl
    || ''
  );
  const downloadPages = normalizeUpdateDownloadPages(
    release.downloadPages || data.downloadPages || [],
    '网盘下载'
  );
  if (legacyExternalUrl && !downloadPages.some(page => page.url === legacyExternalUrl)) {
    downloadPages.unshift({ label: '网盘下载', url: legacyExternalUrl });
  }
  const externalUrl = downloadPages.length ? downloadPages[0].url : legacyExternalUrl;
  const downloadPageUrl = externalUrl || htmlUrl;
  const notes = Array.isArray(release.notes) && release.notes.length
    ? release.notes.slice(0, 4).map(cleanReleaseLine).filter(Boolean)
    : (extractReleaseNotes(release.body || data.body).length ? extractReleaseNotes(release.body || data.body) : UPDATE_FALLBACK_NOTES);
  return {
    configured: true,
    preview: false,
    updateAvailable: data.updateAvailable != null ? !!data.updateAvailable : compareVersions(latestVersion, APP_VERSION) > 0,
    currentVersion: APP_VERSION,
    latestVersion,
    release: {
      tagName: release.tagName || release.tag_name || data.tagName || ('v' + latestVersion),
      name: release.name || data.name || ('Mineradio v' + latestVersion),
      version: latestVersion,
      publishedAt: release.publishedAt || release.published_at || data.publishedAt || '',
      htmlUrl,
      externalUrl,
      downloadPageUrl,
      downloadPages,
      downloadUrl: externalUrl,
      asset: null,
      patch: null,
      patchAvailable: false,
      summary: release.summary || data.summary || notes[0] || '发现新版本，建议更新。',
      notes,
    },
    source: 'manifest',
  };
}
async function readUpdateManifest(ref) {
  const value = String(ref || '').trim();
  if (!value) throw new Error('UPDATE_MANIFEST_MISSING');
  if (/^https?:\/\//i.test(value)) {
    const resp = await fetch(value, {
      headers: { 'User-Agent': `Mineradio/${APP_VERSION}` },
    });
    if (!resp.ok) throw new Error('Update manifest ' + resp.status);
    return resp.json();
  }
  const file = /^file:/i.test(value) ? fileURLToPath(value) : path.resolve(value);
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}
async function fetchManifestUpdateInfo(ref) {
  try {
    const data = await readUpdateManifest(ref);
    return normalizeManifestUpdateInfo(data);
  } catch (err) {
    return localUpdateFallback(err.message || 'Update manifest failed', { configured: true });
  }
}
function beatCacheRootInfo() {
  const dir = path.resolve(BEATMAP_CACHE_DIR);
  const root = path.parse(dir).root;
  const drive = root ? root.replace(/[\\\/]+$/, '').toUpperCase() : '';
  const allowed = !!root && !/^C:$/i.test(drive);
  const available = allowed && fs.existsSync(root);
  return { dir, root, drive, allowed, available };
}
function ensureBeatMapCacheDir() {
  const info = beatCacheRootInfo();
  if (!info.allowed) {
    const err = new Error('BEAT_CACHE_ON_C_DRIVE_DISABLED');
    err.code = 'BEAT_CACHE_ON_C_DRIVE_DISABLED';
    err.info = info;
    throw err;
  }
  if (!info.available) {
    const err = new Error('BEAT_CACHE_DRIVE_UNAVAILABLE');
    err.code = 'BEAT_CACHE_DRIVE_UNAVAILABLE';
    err.info = info;
    throw err;
  }
  fs.mkdirSync(info.dir, { recursive: true });
  return info.dir;
}
function safeBeatMapCacheFile(key) {
  const raw = String(key || '').trim();
  if (!raw || raw.length > 240) return null;
  const hash = crypto.createHash('sha1').update(raw).digest('hex');
  const label = raw.replace(/[^a-z0-9_.-]+/gi, '_').replace(/^_+|_+$/g, '').slice(0, 48) || 'beatmap';
  return path.join(ensureBeatMapCacheDir(), `${label}-${hash}.json`);
}
function compactBeatMapCachePayload(body) {
  const key = String(body && body.key || '').trim();
  const map = body && body.map;
  if (!key || !map || typeof map !== 'object') return null;
  return {
    v: 1,
    key,
    savedAt: Date.now(),
    meta: {
      provider: String(body.provider || '').slice(0, 32),
      title: String(body.title || '').slice(0, 160),
      artist: String(body.artist || '').slice(0, 160),
      mode: String(body.mode || 'mr').slice(0, 32),
    },
    map,
  };
}
function readBeatMapCache(key) {
  const file = safeBeatMapCacheFile(key);
  if (!file || !fs.existsSync(file)) return null;
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  return raw && raw.map ? raw : null;
}
function writeBeatMapCache(body) {
  const payload = compactBeatMapCachePayload(body);
  if (!payload) return { ok: false, error: 'INVALID_BEATMAP_CACHE_PAYLOAD' };
  const file = safeBeatMapCacheFile(payload.key);
  if (!file) return { ok: false, error: 'INVALID_BEATMAP_CACHE_KEY' };
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(payload));
  fs.renameSync(tmp, file);
  return { ok: true, key: payload.key, savedAt: payload.savedAt, dir: path.dirname(file) };
}
function localUpdateFallback(reason, opts) {
  opts = opts || {};
  const configured = !!(opts.configured != null ? opts.configured : false);
  return {
    configured,
    preview: UPDATE_CONFIG.preview,
    updateAvailable: false,
    currentVersion: APP_VERSION,
    latestVersion: APP_VERSION,
    release: {
      tagName: 'v' + APP_VERSION,
      name: 'Mineradio v' + APP_VERSION,
      version: APP_VERSION,
      htmlUrl: '',
      externalUrl: '',
      downloadPageUrl: '',
      downloadPages: [],
      downloadUrl: '',
      asset: null,
      patch: null,
      patchAvailable: false,
      summary: '当前版本，更新检测已就绪。',
      notes: UPDATE_FALLBACK_NOTES,
    },
    reason: reason || '',
  };
}
function updateError(code, message, cause) {
  const err = new Error(message || code);
  err.code = code;
  if (cause) err.cause = cause;
  return err;
}
function classifyUpdateError(err) {
  const code = String(err && err.code || '').trim();
  const message = String(err && err.message || err || '').trim();
  const detail = message || code || '未知错误';
  if (/HASH|DIGEST|CHECKSUM/i.test(code + ' ' + message)) {
    return { code: code || 'UPDATE_HASH_MISMATCH', reason: '文件校验失败，可能是线路缓存异常，已拦截该安装包。', detail };
  }
  if (/SIZE_MISMATCH|content length/i.test(code + ' ' + message)) {
    return { code: code || 'UPDATE_SIZE_MISMATCH', reason: '下载文件大小不一致，可能是网络中断或线路缓存不完整。', detail };
  }
  if (/AbortError|TIMEOUT|ETIMEDOUT|timeout/i.test(code + ' ' + message)) {
    return { code: code || 'UPDATE_TIMEOUT', reason: '连接超时，当前网络到更新线路不稳定。', detail };
  }
  if (/ENOTFOUND|EAI_AGAIN|DNS|fetch failed|getaddrinfo/i.test(code + ' ' + message)) {
    return { code: code || 'UPDATE_DNS_FAILED', reason: '域名解析失败，可能是当前网络无法连接该更新线路。', detail };
  }
  if (/ECONNRESET|ECONNREFUSED|socket|network/i.test(code + ' ' + message)) {
    return { code: code || 'UPDATE_NETWORK_FAILED', reason: '网络连接被中断，已尝试切换更新线路。', detail };
  }
  const http = message.match(/\bHTTP[_\s-]?(\d{3})\b/i) || message.match(/\b(\d{3})\b/);
  if (http) {
    const status = Number(http[1]);
    if (status === 403) return { code: code || 'UPDATE_HTTP_403', reason: '更新线路返回 403，可能被限流或拦截。', detail };
    if (status === 404) return { code: code || 'UPDATE_HTTP_404', reason: '更新文件不存在，可能 release 资源还没有同步完成。', detail };
    if (status >= 500) return { code: code || 'UPDATE_HTTP_5XX', reason: '更新线路服务器异常，请稍后重试。', detail };
    return { code: code || ('UPDATE_HTTP_' + status), reason: '更新线路返回 HTTP ' + status + '。', detail };
  }
  return { code: code || 'UPDATE_FAILED', reason: '更新失败：' + detail, detail };
}
async function fetchWithTimeout(url, opts, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs || 12000);
  try {
    return await fetch(url, Object.assign({}, opts || {}, { signal: controller.signal }));
  } finally {
    clearTimeout(timer);
  }
}
function promiseWithTimeout(promise, timeoutMs, code) {
  let timer = null;
  return Promise.race([
    Promise.resolve(promise),
    new Promise((_, reject) => {
      timer = setTimeout(() => {
        const err = new Error(code || 'PROVIDER_REQUEST_TIMEOUT');
        err.code = code || 'PROVIDER_REQUEST_TIMEOUT';
        reject(err);
      }, Math.max(250, Number(timeoutMs) || 5000));
    }),
  ]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}
async function readStreamChunkWithTimeout(reader, timeoutMs) {
  let timer = null;
  try {
    return await Promise.race([
      reader.read(),
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          const err = new Error('UPSTREAM_STREAM_IDLE_TIMEOUT');
          err.code = 'UPSTREAM_STREAM_IDLE_TIMEOUT';
          reject(err);
        }, timeoutMs || 12000);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
async function fetchTextFromCandidates(candidates, timeoutMs) {
  const list = Array.isArray(candidates) && candidates.length ? candidates : [];
  const failures = [];
  for (let i = 0; i < list.length; i++) {
    const candidate = list[i];
    try {
      const resp = await fetchWithTimeout(candidate.url, {
        headers: { 'User-Agent': `Mineradio/${APP_VERSION}` },
      }, timeoutMs || 6500);
      if (!resp.ok) throw updateError('HTTP_' + resp.status, 'HTTP ' + resp.status);
      return { text: await resp.text(), candidate };
    } catch (err) {
      const info = classifyUpdateError(err);
      failures.push(candidate.label + ': ' + info.reason);
    }
  }
  throw updateError('UPDATE_ALL_LINES_FAILED', failures.join('；') || 'All update lines failed');
}
function yamlScalar(text, key) {
  const pattern = new RegExp('^\\s*' + key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*:\\s*(.+?)\\s*$', 'm');
  const match = String(text || '').match(pattern);
  if (!match) return '';
  return match[1].trim().replace(/^['"]|['"]$/g, '');
}
function parseLatestYmlUpdateInfo(text, reason) {
  const latestVersion = normalizeVersion(yamlScalar(text, 'version') || APP_VERSION) || APP_VERSION;
  const releaseDate = yamlScalar(text, 'releaseDate');
  const htmlUrl = `https://github.com/${UPDATE_CONFIG.owner}/${UPDATE_CONFIG.repo}/releases/tag/v${latestVersion}`;
  return {
    configured: true,
    preview: false,
    updateAvailable: compareVersions(latestVersion, APP_VERSION) > 0,
    currentVersion: APP_VERSION,
    latestVersion,
    release: {
      tagName: 'v' + latestVersion,
      name: 'Mineradio v' + latestVersion,
      version: latestVersion,
      publishedAt: releaseDate,
      htmlUrl,
      externalUrl: '',
      downloadPageUrl: htmlUrl,
      downloadPages: [],
      downloadUrl: '',
      asset: null,
      patch: null,
      patchAvailable: false,
      summary: '发现新版本，请前往发布页面获取安装包。',
      notes: ['更新入口已改为浏览器外部下载', 'Mineradio 不再在本地下载或应用补丁'],
    },
    source: 'latest-yml',
    reason: reason || '',
  };
}
async function fetchLatestYmlUpdateInfo(reason) {
  if (!UPDATE_CONFIG.configured || UPDATE_CONFIG.provider !== 'github') throw updateError('UPDATE_REPOSITORY_NOT_CONFIGURED');
  const latestYmlUrl = `https://github.com/${encodeURIComponent(UPDATE_CONFIG.owner)}/${encodeURIComponent(UPDATE_CONFIG.repo)}/releases/latest/download/latest.yml`;
  const candidates = uniqueDownloadCandidates(latestYmlUrl);
  const result = await fetchTextFromCandidates(candidates, 6500);
  return parseLatestYmlUpdateInfo(result.text, reason);
}
async function fetchLatestUpdateInfo() {
  if (UPDATE_CONFIG.manifest) return fetchManifestUpdateInfo(UPDATE_CONFIG.manifest);
  if (!UPDATE_CONFIG.configured || UPDATE_CONFIG.provider !== 'github') return localUpdateFallback();
  const apiUrl = `https://api.github.com/repos/${encodeURIComponent(UPDATE_CONFIG.owner)}/${encodeURIComponent(UPDATE_CONFIG.repo)}/releases/latest`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8500);
  try {
    const resp = await fetch(apiUrl, {
      signal: controller.signal,
      headers: {
        'User-Agent': `Mineradio/${APP_VERSION}`,
        'Accept': 'application/vnd.github+json',
      },
    });
    if (!resp.ok) {
      try { return await fetchLatestYmlUpdateInfo('GitHub Releases ' + resp.status); }
      catch (_) { return localUpdateFallback('GitHub Releases ' + resp.status, { configured: true }); }
    }
    const data = await resp.json();
    const latestVersion = normalizeVersion(data.tag_name || data.name || APP_VERSION) || APP_VERSION;
    const htmlUrl = safeExternalUpdateUrl(data.html_url || '');
    const downloadPages = extractReleaseDownloadPages(data.body);
    const externalUrl = downloadPages.length ? downloadPages[0].url : '';
    const downloadPageUrl = externalUrl || htmlUrl;
    const notes = extractReleaseNotes(data.body).length ? extractReleaseNotes(data.body) : UPDATE_FALLBACK_NOTES;
    return {
      configured: true,
      preview: false,
      updateAvailable: compareVersions(latestVersion, APP_VERSION) > 0,
      currentVersion: APP_VERSION,
      latestVersion,
      release: {
        tagName: data.tag_name || ('v' + latestVersion),
        name: data.name || ('Mineradio v' + latestVersion),
        version: latestVersion,
        publishedAt: data.published_at || '',
        htmlUrl,
        externalUrl,
        downloadPageUrl,
        downloadPages,
        downloadUrl: externalUrl,
        asset: null,
        patch: null,
        patchAvailable: false,
        summary: notes[0] || '发现新版本，建议更新。',
        notes,
      },
    };
  } catch (err) {
    const reason = err && err.message || 'Update check failed';
    try { return await fetchLatestYmlUpdateInfo(reason); }
    catch (fallbackErr) { return localUpdateFallback((fallbackErr && fallbackErr.message) || reason, { configured: true }); }
  } finally {
    clearTimeout(timer);
  }
}
function readRequestBody(req) {
  return new Promise(resolve => {
    let raw = '';
    req.on('data', chunk => {
      raw += chunk;
      if (raw.length > 8 * 1024 * 1024) req.destroy();
    });
    req.on('end', () => {
      if (!raw) { resolve({}); return; }
      try { resolve(JSON.parse(raw)); }
      catch (e) {
        const params = new URLSearchParams(raw);
        const out = {};
        params.forEach((v, k) => { out[k] = v; });
        resolve(out);
      }
    });
    req.on('error', () => resolve({}));
  });
}
function normalizeApiCode(payload) {
  const body = payload && (payload.body || payload);
  return Number((body && body.code) || (body && body.body && body.body.code) || (payload && payload.status) || 0);
}
function normalizeApiMessage(payload) {
  const body = payload && (payload.body || payload);
  return (body && (body.message || body.msg || body.error)) || (body && body.body && (body.body.message || body.body.msg || body.body.error)) || '';
}
function parseCookieString(cookieText) {
  const out = {};
  String(cookieText || '').split(';').forEach(part => {
    const raw = String(part || '').trim();
    if (!raw) return;
    const idx = raw.indexOf('=');
    if (idx <= 0) return;
    const key = raw.slice(0, idx).trim();
    const value = raw.slice(idx + 1).trim();
    if (key) out[key] = value;
  });
  return out;
}
function serializeCookieObject(obj) {
  return Object.keys(obj || {})
    .filter(k => obj[k] != null && String(obj[k]) !== '')
    .map(k => k + '=' + String(obj[k]))
    .join('; ');
}
function qqCookieObject() {
  return parseCookieString(qqCookie);
}
function normalizeQQUin(raw) {
  const digits = String(raw || '').replace(/\D/g, '');
  return digits.replace(/^0+/, '') || digits;
}
function qqCookieUin(obj) {
  obj = obj || qqCookieObject();
  const isWechat = !!obj.wxopenid || Number(obj.login_type) === 2;
  const raw = isWechat ? (obj.wxuin || obj.uin || obj.p_uin) : (obj.uin || obj.qqmusic_uin || obj.wxuin || obj.p_uin);
  return normalizeQQUin(raw);
}
function qqCookieMusicKey(obj) {
  obj = obj || qqCookieObject();
  return obj.qm_keyst || obj.qqmusic_key || obj.music_key || obj.p_skey || obj.skey ||
    obj.psrf_qqaccess_token || obj.psrf_qqrefresh_token || obj.wxrefresh_token || obj.wxskey || '';
}
function qqCookiePlaybackKey(obj) {
  obj = obj || qqCookieObject();
  return obj.qm_keyst || obj.qqmusic_key || obj.music_key || obj.wxskey || '';
}
function decodeQQCookieValue(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  const candidates = [raw];
  if (/^(?:[0-9a-fA-F]{2}){2,}$/.test(raw)) {
    try {
      const decodedHex = Buffer.from(raw, 'hex').toString('utf8').trim();
      if (decodedHex && /[^\x20-\x7e]/.test(decodedHex)) candidates.push(decodedHex);
    } catch (e) {}
  }
  const plusSafe = raw.replace(/\+/g, '%20');
  try { candidates.push(decodeURIComponent(plusSafe).trim()); } catch (e) {}
  const percentBytes = [];
  let hasPercentBytes = false;
  for (let i = 0; i < plusSafe.length; i += 1) {
    const ch = plusSafe[i];
    const hex = plusSafe.slice(i + 1, i + 3);
    if (ch === '%' && /^[0-9a-fA-F]{2}$/.test(hex)) {
      percentBytes.push(parseInt(hex, 16));
      hasPercentBytes = true;
      i += 2;
    } else {
      const text = ch === '+' ? ' ' : ch;
      for (const byte of Buffer.from(text, 'utf8')) percentBytes.push(byte);
    }
  }
  if (hasPercentBytes && percentBytes.length) {
    const buf = Buffer.from(percentBytes);
    try { candidates.push(new TextDecoder('gb18030').decode(buf).trim()); } catch (e) {}
    try { candidates.push(buf.toString('utf8').trim()); } catch (e) {}
  }
  for (const item of candidates.slice()) {
    if (!item) continue;
    if (/\\u[0-9a-fA-F]{4}/.test(item)) {
      try { candidates.push(JSON.parse('"' + item.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\\\\u/g, '\\u') + '"').trim()); } catch (e) {}
    }
    if (/[ÃÂ]|[\u00c0-\u00ff][\u0080-\u00bf]/.test(item)) {
      try { candidates.push(Buffer.from(item, 'latin1').toString('utf8').trim()); } catch (e) {}
    }
  }
  function score(text) {
    text = String(text || '').trim();
    if (!text) return 1e9;
    let s = 0;
    s += (text.match(/\uFFFD/g) || []).length * 80;
    s += (text.match(/%[0-9a-fA-F]{2}/g) || []).length * 10;
    s += (text.match(/\\u[0-9a-fA-F]{4}/g) || []).length * 8;
    s += (text.match(/[ÃÂ]/g) || []).length * 34;
    s += (text.match(/[\u0080-\u009f]/g) || []).length * 42;
    s += (text.match(/[\x00-\x08\x0e-\x1f\x7f]/g) || []).length * 50;
    s -= (text.match(/[\u4e00-\u9fff]/g) || []).length * 2;
    return s + Math.min(text.length, 80) * 0.02;
  }
  return candidates
    .filter(Boolean)
    .sort((a, b) => score(a) - score(b))[0]
    .trim();
}
function qqCookieNickname(obj, uin) {
  obj = obj || qqCookieObject();
  uin = normalizeQQUin(uin || qqCookieUin(obj));
  const padded = uin ? '0' + uin : '';
  const keys = [
    uin && ('ptnick_' + uin),
    padded && ('ptnick_' + padded),
    'ptnick',
    'nick',
    'nickname',
    'qq_nickname'
  ].filter(Boolean);
  for (const key of keys) {
    if (obj[key]) {
      const nick = decodeQQCookieValue(obj[key]);
      if (nick) return nick;
    }
  }
  const ptnickKey = Object.keys(obj).find(key => /^ptnick_/i.test(key) && obj[key]);
  return ptnickKey ? decodeQQCookieValue(obj[ptnickKey]) : '';
}
function qqCookieAvatar(obj, uin) {
  obj = obj || qqCookieObject();
  const direct = obj.qqmusic_avatar || obj.avatar || obj.avatarUrl || obj.headpic || '';
  if (direct) return decodeQQCookieValue(direct);
  uin = normalizeQQUin(uin || qqCookieUin(obj));
  return uin ? `https://q1.qlogo.cn/g?b=qq&nk=${encodeURIComponent(uin)}&s=100` : '';
}
function normalizeQQCookieInput(cookieText) {
  const obj = parseCookieString(cookieText);
  if ((obj.wxopenid || Number(obj.login_type) === 2) && obj.wxuin) obj.uin = obj.wxuin;
  if (!obj.uin && (obj.qqmusic_uin || obj.p_uin)) obj.uin = obj.qqmusic_uin || obj.p_uin;
  if (obj.uin) obj.uin = normalizeQQUin(obj.uin);
  return serializeCookieObject(obj);
}
function playbackRestriction(provider, category, message, action, extra) {
  return {
    provider,
    category,
    action: action || '',
    message,
    ...(extra || {}),
  };
}
function classifyNeteasePlaybackRestriction(lastData, loginInfo) {
  const loggedIn = !!(loginInfo && loginInfo.loggedIn);
  const vipReady = !!(loginInfo && (loginInfo.isVip || loginInfo.isSvip || loginInfo.vipLevel === 'vip' || loginInfo.vipLevel === 'svip' || Number(loginInfo.vipType || 0) > 0));
  const fee = Number(lastData && lastData.fee);
  const code = Number(lastData && lastData.code);
  const freeTrial = lastData && lastData.freeTrialInfo;
  if (!loggedIn) {
    return playbackRestriction('netease', 'login_required', '网易云需要登录后尝试获取完整播放地址', 'login', { code, fee });
  }
  if (freeTrial) {
    return playbackRestriction('netease', 'trial_only', '网易云仅返回试听片段，完整播放需要会员或购买', 'upgrade', { code, fee });
  }
  if (fee === 1) {
    if (vipReady) {
      return playbackRestriction('netease', 'copyright_unavailable', '当前会员状态下仍未取得可播放地址，已尝试在网易云内匹配同一录音版本', 'switch_source', { code, fee });
    }
    return playbackRestriction('netease', 'vip_required', '网易云歌曲需要 VIP 权限，当前无法获取完整播放地址', 'upgrade', { code, fee });
  }
  if (fee === 4) {
    return playbackRestriction('netease', 'paid_required', '网易云歌曲需要单曲、专辑购买或更高权限', 'purchase', { code, fee });
  }
  if (fee === 8) {
    return playbackRestriction('netease', 'copyright_unavailable', '当前网易云版本没有返回完整音源，已尝试匹配站内同一录音版本', 'switch_source', { code, fee });
  }
  if (code === 404 || code === 403) {
    return playbackRestriction('netease', 'copyright_unavailable', '网易云版权暂不可播，换源或稍后重试会更稳', 'switch_source', { code, fee });
  }
  return playbackRestriction('netease', 'url_unavailable', '网易云没有返回可播放地址，可能是版权、会员或地区限制', loggedIn ? 'switch_source' : 'login', { code, fee });
}
function classifyQQPlaybackRestriction(info, session) {
  const hasSession = typeof session === 'object' ? !!session.hasSession : !!session;
  const hasPlaybackKey = typeof session === 'object' ? !!session.hasPlaybackKey : hasSession;
  const rawMsg = String((info && (info.msg || info.tips || info.errmsg || info.message)) || '').trim();
  const code = Number((info && (info.result || info.code || info.errtype)) || 0);
  const lower = rawMsg.toLowerCase();
  if (!hasSession) {
    return playbackRestriction('qq', 'login_required', 'QQ 音乐需要登录或授权后才能获取播放地址', 'login', { code, rawMessage: rawMsg });
  }
  if (!hasPlaybackKey && code === 104003) {
    return playbackRestriction('qq', 'login_required', 'QQ 音乐当前只拿到了网页登录状态，还缺少播放授权，请重新打开官方 QQ 音乐登录窗口完成授权', 'login', { code, rawMessage: rawMsg, missingPlaybackKey: true });
  }
  if (code === 104003) {
    return playbackRestriction('qq', 'copyright_unavailable', 'QQ 音乐没有给当前版本返回播放地址，通常是版权、会员或官方版本限制，可以换一个搜索结果或切到网易云源', 'switch_source', { code, rawMessage: rawMsg });
  }
  if (/vip|会员|付费|购买|数字专辑|专辑|pay/.test(lower + rawMsg)) {
    return playbackRestriction('qq', 'paid_required', 'QQ 音乐歌曲需要会员、购买或数字专辑权限', 'upgrade', { code, rawMessage: rawMsg });
  }
  if (code && code !== 0) {
    return playbackRestriction('qq', 'copyright_unavailable', rawMsg || 'QQ 音乐版权暂不可播或仅官方客户端可播', 'switch_source', { code, rawMessage: rawMsg });
  }
  return playbackRestriction('qq', 'url_unavailable', 'QQ 音乐没有返回播放地址，可能受版权、会员或官方客户端限制', 'switch_source', { code, rawMessage: rawMsg });
}
const NETEASE_QUALITY_CANDIDATES = [
  { level: 'jymaster', br: 1999000, label: '超清母带', svip: true },
  { level: 'hires',    br: 1999000, label: '高清臻音' },
  { level: 'lossless', br: 1411000, label: '无损' },
  { level: 'exhigh',   br: 999000,  label: '极高' },
  { level: 'standard', br: 128000,  label: '标准' },
];
const NETEASE_DIRECT_RESOLVE_BUDGET_MS = 4800;
const NETEASE_SOURCE_MATCH_TOTAL_BUDGET_MS = 8000;
const NETEASE_SOURCE_MATCH_LOOKUP_BUDGET_MS = 4800;
const NETEASE_SONG_URL_TOTAL_BUDGET_MS = 12000;
const QQ_QUALITY_CANDIDATE_TEMPLATES = [
  { prefix: 'RS01', ext: '.flac', level: 'hires', label: 'Hi-Res FLAC' },
  { prefix: 'F000', ext: '.flac', level: 'lossless', label: '无损 FLAC' },
  { prefix: 'M800', ext: '.mp3', level: 'exhigh', label: '320k MP3' },
  { prefix: 'M500', ext: '.mp3', level: 'standard', label: '128k MP3' },
  { prefix: 'C400', ext: '.m4a', level: 'aac', label: 'AAC/M4A' },
];
function normalizeQualityPreference(value) {
  const raw = String(value || '').toLowerCase().trim();
  if (['jymaster', 'master', 'studio', 'svip'].includes(raw)) return 'jymaster';
  if (['hires', 'hi-res', 'highres', 'zhenyin', 'spatial'].includes(raw)) return 'hires';
  if (['lossless', 'flac', 'sq'].includes(raw)) return 'lossless';
  if (['exhigh', 'high', '320', '320k', 'hq'].includes(raw)) return 'exhigh';
  if (['standard', 'normal', '128', '128k', 'std'].includes(raw)) return 'standard';
  return 'hires';
}
function qualityCandidatesFrom(target, candidates) {
  target = normalizeQualityPreference(target);
  let start = candidates.findIndex(item => item.level === target);
  if (start < 0) start = 0;
  return candidates.slice(start);
}
function hasNeteaseSvip(loginInfo) {
  return !!(loginInfo && loginInfo.loggedIn && (loginInfo.vipLevel === 'svip' || loginInfo.isSvip));
}
function mapArtists(raw) {
  return (raw || [])
    .map(a => ({ id: a && a.id, name: (a && a.name) || '' }))
    .filter(a => a.name);
}
function mapSongRecord(s) {
  s = s || {};
  const artists = mapArtists(s.ar || s.artists);
  const album = s.al || s.album || {};
  return {
    provider: 'netease',
    source: 'netease',
    type: 'song',
    id: s.id,
    name: s.name,
    artist: artists.map(a => a.name).join(' / '),
    artists,
    artistId: artists[0] && artists[0].id,
    album: album.name || '',
    albumId: album.id || '',
    cover: album.picUrl || album.coverUrl || '',
    duration: s.dt || s.duration || 0,
    popularity: Number(s.pop || s.popularity || s.score || s.hotScore || 0) || 0,
    searchRank: s.rank === null || s.rank === undefined || s.rank === '' ? null : Number(s.rank),
    fee: s.fee,
  };
}
function mapDiscoverPlaylist(pl, tag) {
  pl = pl || {};
  const creator = pl.creator || pl.user || {};
  const id = pl.id || pl.resourceId || pl.creativeId;
  return {
    provider: 'netease',
    source: 'netease',
    type: 'playlist',
    id,
    name: pl.name || pl.title || '',
    cover: pl.picUrl || pl.coverImgUrl || pl.coverUrl || pl.uiElement && pl.uiElement.image && pl.uiElement.image.imageUrl || '',
    trackCount: pl.trackCount || pl.songCount || pl.programCount || 0,
    playCount: pl.playCount || pl.playcount || 0,
    creator: creator.nickname || creator.name || '',
    tag: tag || pl.alg || '',
  };
}

function lowSignalText(value) {
  return String(value || '').trim().toLowerCase();
}

function isLowSignalPodcastItem(item) {
  const name = lowSignalText(item && (item.name || item.title || item.radioName));
  const sub = lowSignalText(item && (item.djName || item.category || item.desc || item.sub));
  const text = name + ' ' + sub;
  return /购买播客|付费精品|qzone|空间背景音乐|背景音乐|四只烤翅|试纸烤翅/i.test(text);
}

const QQ_LIKED_PLAYLIST_ID = 'liked';
const QQ_LIKED_DIRID = 201;
const QQ_LIKED_PLAYLIST_NAME = 'QQ 音乐·我的喜欢';
const QQ_LIKED_PLAYLIST_COVER = 'https://y.gtimg.cn/mediastyle/global/img/cover_like.png';
const QQ_LIKED_AUTH_MESSAGE = 'QQ 音乐“我的喜欢”需要完整 QQ 音乐授权。请重新打开官方 QQ 音乐登录窗口，等待进入播放器页后再关闭。';
const qqLikedPlaylistCoverByUser = new Map();

function qqLikedPlaylistUserKey(info) {
  return String(info && (info.userId || info.uin) || '').trim();
}

function getCachedQQLikedPlaylistCover(info) {
  const key = qqLikedPlaylistUserKey(info);
  return key ? String(qqLikedPlaylistCoverByUser.get(key) || '') : '';
}

function rememberQQLikedPlaylistCover(info, cover) {
  const key = qqLikedPlaylistUserKey(info);
  cover = String(cover || '').trim();
  if (key && cover) qqLikedPlaylistCoverByUser.set(key, cover);
  else if (key) qqLikedPlaylistCoverByUser.delete(key);
  return cover;
}

function clearQQLikedPlaylistCoverCache() {
  qqLikedPlaylistCoverByUser.clear();
}

function isQQLikedPlaylistId(id) {
  const value = String(id || '').trim().toLowerCase();
  return value === QQ_LIKED_PLAYLIST_ID || value === 'qq-liked' || value === String(QQ_LIKED_DIRID);
}

function isQQFavoritePlaylist(pl) {
  if (pl && (isQQLikedPlaylistId(pl.id) || Number(pl.dirid || 0) === QQ_LIKED_DIRID)) return true;
  const name = String(pl && pl.name || pl && pl.diss_name || '').trim();
  const normalizedName = name.replace(/[·•・_\-\s]+/g, '').toLowerCase();
  return [
    '我喜欢',
    '我的喜欢',
    '喜欢的音乐',
    'qq音乐我喜欢',
    'qq音乐我的喜欢',
    'qq音乐喜欢的音乐',
  ].includes(normalizedName);
}

function isQzoneBackgroundPlaylist(pl) {
  const text = String((pl && pl.name || '') + ' ' + (pl && pl.creator || '')).toLowerCase();
  return /qzone|空间|背景音乐/i.test(text);
}
async function requireLogin(res) {
  const info = await getLoginInfo();
  if (!info.loggedIn || !info.userId) {
    sendJSON(res, { error: 'LOGIN_REQUIRED', loggedIn: false }, 401);
    return null;
  }
  return info;
}

// ---------- 业务: 搜索 ----------
//   优先用 cloudsearch (新接口, 字段更全, picUrl 更稳定)
//   对于仍然缺失封面的歌曲, 用 song_detail 批量补齐
async function handleSearch(keywords, limit, offset) {
  limit = Math.max(1, Math.min(50, Number(limit) || 20));
  offset = Math.max(0, Number(offset) || 0);
  console.log('[Search]', keywords, 'limit:', limit, 'offset:', offset);
  const result = await cloudsearch({ keywords, limit, offset, cookie: userCookie });
  const songs = result.body && result.body.result && result.body.result.songs ? result.body.result.songs : [];

  let mapped = songs.map(s => {
    return mapSongRecord(s);
  });

  // 兜底: 补齐缺失的封面
  const missing = mapped.filter(s => !s.cover).map(s => s.id);
  if (missing.length) {
    try {
      console.log('[Search] backfilling covers for', missing.length, 'songs');
      const dd = await song_detail({ ids: missing.join(','), cookie: userCookie });
      const songsArr = (dd.body && dd.body.songs) || [];
      const idToPic = {};
      songsArr.forEach(s => {
        const pic = (s.al && s.al.picUrl) || (s.album && s.album.picUrl) || '';
        if (pic) idToPic[s.id] = pic;
      });
      mapped = mapped.map(s => s.cover ? s : { ...s, cover: idToPic[s.id] || '' });
    } catch (e) { console.warn('[Search] backfill failed:', e.message); }
  }

  return mapped;
}

const NETEASE_SOURCE_MATCH_POSITIVE_TTL_MS = 12 * 60 * 60 * 1000;
const NETEASE_SOURCE_MATCH_NEGATIVE_TTL_MS = 5 * 60 * 1000;
const NETEASE_SOURCE_MATCH_MAX_CANDIDATES = 4;
const neteaseSourceMatchCache = new Map();

function neteaseSourceMatchText(value) {
  return String(value || '').normalize('NFKC').toLowerCase()
    .replace(/[（(【\[].*?[）)】\]]/g, '')
    .replace(/[\s·・\-—_.,，。:：'"“”‘’/\\|!?！？]+/g, '');
}
function neteaseSourceMatchDurationMs(value) {
  let duration = Number(value) || 0;
  if (duration > 0 && duration < 10000) duration *= 1000;
  return Math.max(0, duration);
}
function neteaseSourceMatchArtists(song) {
  const list = song && (song.ar || song.artists) || [];
  return (Array.isArray(list) ? list : []).map(artist => ({
    id: String(artist && artist.id || ''),
    name: neteaseSourceMatchText(artist && artist.name || ''),
  })).filter(artist => artist.id || artist.name);
}
function neteaseSourceMatchVersionTokens(song) {
  const aliases = song && (song.alia || song.alias) || [];
  const text = String((song && song.name || '') + ' ' + (Array.isArray(aliases) ? aliases.join(' ') : aliases || '')).toLowerCase();
  const rules = [
    ['live', /\blive\b|现场|演唱会/],
    ['cover', /\bcover\b|翻唱/],
    ['remix', /\bremix\b|\b(?:pop |radio |club |digital dog )?mix\b|mix版/],
    ['remaster', /\bremaster(?:ed)?\b|重制/],
    ['rerecord', /\bre[ -]?record(?:ed|ing)?\b|重录/],
    ['named-version', /taylor['’]?s version|\bversion\b|\bver\.?\b|版本/],
    ['edit', /\bradio edit\b|\bedit\b|剪辑版/],
    ['alternate-cut', /\bstripped\b|\bmono\b|\bstereo\b|\bcommentary\b/],
    ['instrumental', /\binstrumental\b|伴奏|\bkaraoke\b/],
    ['acoustic', /\bacoustic\b|不插电/],
    ['speed', /\bnightcore\b|\bsped up\b|\bslowed(?: and reverb)?\b|加速|慢速|变速/],
    ['dj', /\bdj\b|dj版/],
    ['demo', /\bdemo\b|试听版/],
  ];
  return rules.filter(rule => rule[1].test(text)).map(rule => rule[0]);
}
function neteaseSourceMatchMediaProfiles(song) {
  const profiles = [];
  ['h', 'm', 'l', 'sq', 'hr', 'hMusic', 'mMusic', 'lMusic', 'sqMusic', 'hrMusic'].forEach(key => {
    const item = song && song[key];
    if (!item) return;
    const profile = {
      br: Number(item.br || item.bitrate || 0) || 0,
      size: Number(item.size || 0) || 0,
      duration: Number(item.playTime || item.playtime || item.duration || 0) || 0,
      sr: Number(item.sr || item.sampleRate || 0) || 0,
    };
    if (profile.br || profile.size) profiles.push(profile);
  });
  return profiles;
}
function neteaseSourceMatchFingerprintCount(source, candidate) {
  const sourceProfiles = neteaseSourceMatchMediaProfiles(source);
  const candidateProfiles = neteaseSourceMatchMediaProfiles(candidate);
  let matches = 0;
  sourceProfiles.forEach(left => {
    if (candidateProfiles.some(right =>
      left.br && left.br === right.br &&
      left.size && left.size === right.size &&
      (!left.duration || !right.duration || Math.abs(left.duration - right.duration) <= 10) &&
      (!left.sr || !right.sr || left.sr === right.sr)
    )) matches++;
  });
  return matches;
}
function neteaseSourceMatchArtistSetEqual(sourceArtists, candidateArtists) {
  const sourceIds = [...new Set(sourceArtists.map(artist => artist.id).filter(Boolean))].sort();
  const candidateIds = [...new Set(candidateArtists.map(artist => artist.id).filter(Boolean))].sort();
  if (sourceIds.length && candidateIds.length) {
    return sourceIds.length === candidateIds.length && sourceIds.every((id, index) => id === candidateIds[index]);
  }
  const sourceNames = [...new Set(sourceArtists.map(artist => artist.name).filter(Boolean))].sort();
  const candidateNames = [...new Set(candidateArtists.map(artist => artist.name).filter(Boolean))].sort();
  return sourceNames.length > 0 && sourceNames.length === candidateNames.length && sourceNames.every((name, index) => name === candidateNames[index]);
}
function neteaseSourceMatchCandidateScore(source, candidate) {
  if (!source || !candidate || String(source.id || '') === String(candidate.id || '')) return -1;
  if (neteaseSourceMatchText(source.name) !== neteaseSourceMatchText(candidate.name)) return -1;
  const sourceVersions = neteaseSourceMatchVersionTokens(source);
  const candidateVersions = neteaseSourceMatchVersionTokens(candidate);
  if (sourceVersions.join('|') !== candidateVersions.join('|')) return -1;
  const sourceArtists = neteaseSourceMatchArtists(source);
  const candidateArtists = neteaseSourceMatchArtists(candidate);
  const sourceIds = sourceArtists.map(artist => artist.id).filter(Boolean);
  const candidateIds = candidateArtists.map(artist => artist.id).filter(Boolean);
  const artistIdMatch = sourceIds.length && candidateIds.length && sourceIds.some(id => candidateIds.indexOf(id) >= 0);
  const artistNameMatch = sourceArtists.some(left => candidateArtists.some(right => left.name && right.name && left.name === right.name));
  const artistSetMatch = neteaseSourceMatchArtistSetEqual(sourceArtists, candidateArtists);
  if (!artistIdMatch && !artistNameMatch) return -1;
  const sourceDuration = neteaseSourceMatchDurationMs(source.dt || source.duration);
  const candidateDuration = neteaseSourceMatchDurationMs(candidate.dt || candidate.duration);
  const durationDiff = sourceDuration && candidateDuration ? Math.abs(sourceDuration - candidateDuration) : 0;
  const durationLimit = sourceDuration ? Math.max(1800, sourceDuration * 0.012) : 0;
  if (durationLimit && durationDiff > durationLimit) return -1;
  const fingerprintMatches = neteaseSourceMatchFingerprintCount(source, candidate);
  const officialRecommendation = !!candidate.__officialSourceMatch;
  if (!fingerprintMatches && (!artistSetMatch || !sourceDuration || !candidateDuration || durationDiff > (officialRecommendation ? 1800 : 600))) return -1;
  const privilege = candidate.__privilege || candidate.privilege || {};
  let score = fingerprintMatches * 120;
  if (artistIdMatch) score += 70;
  else if (artistNameMatch) score += 42;
  if (artistSetMatch) score += 18;
  if (officialRecommendation) score += 240;
  if (sourceDuration && candidateDuration) score += Math.max(0, 45 - durationDiff / 100);
  if (Number(privilege.pl || 0) > 0 && String(privilege.plLevel || '').toLowerCase() !== 'none') score += 22;
  score += Math.min(20, Number(candidate.pop || candidate.popularity || candidate.score || 0) / 5 || 0);
  return score;
}
function neteaseSourceMatchCacheKey(id, hints) {
  hints = hints || {};
  return [
    String(id || ''),
    neteaseSourceMatchText(hints.name || hints.title),
    neteaseSourceMatchText(hints.artist),
    Math.round(neteaseSourceMatchDurationMs(hints.duration) / 1000),
  ].join('|');
}
function readNeteaseSourceMatchCache(key) {
  const entry = neteaseSourceMatchCache.get(key);
  if (!entry) return null;
  const ttl = entry.candidates && entry.candidates.length ? NETEASE_SOURCE_MATCH_POSITIVE_TTL_MS : NETEASE_SOURCE_MATCH_NEGATIVE_TTL_MS;
  if (Date.now() - entry.at > ttl) {
    neteaseSourceMatchCache.delete(key);
    return null;
  }
  return entry.candidates;
}
function writeNeteaseSourceMatchCache(key, candidates) {
  neteaseSourceMatchCache.set(key, { at: Date.now(), candidates: candidates || [] });
  while (neteaseSourceMatchCache.size > 256) neteaseSourceMatchCache.delete(neteaseSourceMatchCache.keys().next().value);
}
function neteaseSourceMatchHintArtists(hints) {
  hints = hints || {};
  const ids = String(hints.artistIds || hints.artistId || '').split(',').map(value => value.trim()).filter(Boolean);
  let names = String(hints.artistNames || '').split('\u001f').map(value => value.trim()).filter(Boolean);
  if (!names.length && String(hints.artist || '').trim()) names = [String(hints.artist).trim()];
  const count = Math.max(ids.length, names.length);
  const artists = [];
  for (let index = 0; index < count; index++) {
    const id = ids[index] || '';
    const name = names[index] || (count === 1 ? String(hints.artist || '').trim() : '');
    if (id || name) artists.push({ id, name });
  }
  return artists;
}
function mergeNeteaseSourceMatchSong(detailSong, searchSong, hints) {
  const detail = detailSong || {};
  const searchItem = searchSong || {};
  const merged = { ...searchItem, ...detail };
  const rawDetailArtists = detail.ar || detail.artists || [];
  const rawSearchArtists = searchItem.ar || searchItem.artists || [];
  const detailArtists = (Array.isArray(rawDetailArtists) ? rawDetailArtists : []).filter(artist => artist && (artist.id || String(artist.name || '').trim()));
  const searchArtists = (Array.isArray(rawSearchArtists) ? rawSearchArtists : []).filter(artist => artist && (artist.id || String(artist.name || '').trim()));
  const hintArtists = neteaseSourceMatchHintArtists(hints);
  const artists = (Array.isArray(detailArtists) && detailArtists.length)
    ? detailArtists
    : ((Array.isArray(searchArtists) && searchArtists.length) ? searchArtists : hintArtists);
  const detailAlbum = detail.al || detail.album || {};
  const searchAlbum = searchItem.al || searchItem.album || {};
  const album = { ...searchAlbum, ...detailAlbum };
  album.name = String(detailAlbum.name || '').trim() || String(searchAlbum.name || '').trim() || hints && hints.album || '';
  merged.id = detail.id || searchItem.id || hints && hints.id || '';
  merged.name = String(detail.name || '').trim() || String(searchItem.name || '').trim() || hints && (hints.name || hints.title) || '';
  merged.ar = artists;
  merged.artists = artists;
  merged.al = album;
  merged.album = album;
  merged.dt = detail.dt || detail.duration || searchItem.dt || searchItem.duration || neteaseSourceMatchDurationMs(hints && hints.duration);
  ['h', 'm', 'l', 'sq', 'hr', 'hMusic', 'mMusic', 'lMusic', 'sqMusic', 'hrMusic'].forEach(key => {
    if (!merged[key] && searchItem[key]) merged[key] = searchItem[key];
  });
  return merged;
}
async function findNeteaseSameTrackCandidates(id, hints, lookupDeadline) {
  hints = hints || {};
  const deadline = Number(lookupDeadline) > 0 ? Number(lookupDeadline) : Date.now() + NETEASE_SOURCE_MATCH_LOOKUP_BUDGET_MS;
  const sourceId = String(id || '').trim();
  const title = String(hints.name || hints.title || '').trim();
  const artist = String(hints.artist || '').trim();
  if (!sourceId || !title || !artist) return [];
  const cacheKey = neteaseSourceMatchCacheKey(sourceId, hints);
  const cached = readNeteaseSourceMatchCache(cacheKey);
  if (cached) return cached;
  const query = [title, artist].filter(Boolean).join(' ');
  let searchSongs = [];
  try {
    const searchBudget = Math.min(3000, Math.max(500, deadline - Date.now()));
    const result = await promiseWithTimeout(cloudsearch({ keywords: query, type: 1, limit: 16, cookie: userCookie }), searchBudget, 'NETEASE_SOURCE_SEARCH_TIMEOUT');
    searchSongs = result.body && result.body.result && Array.isArray(result.body.result.songs) ? result.body.result.songs : [];
  } catch (err) {
    console.warn('[NeteaseSourceMatch] search failed:', err.code || err.message);
    return [];
  }
  const searchById = new Map(searchSongs.map(song => [String(song && song.id || ''), song]));
  const detailIds = [sourceId].concat(searchSongs.slice(0, 12).map(song => String(song && song.id || '')).filter(Boolean));
  let detailSongs = [];
  let privileges = [];
  try {
    const detailBudget = Math.min(2000, Math.max(500, deadline - Date.now()));
    const detail = await promiseWithTimeout(song_detail({ ids: [...new Set(detailIds)].join(','), cookie: userCookie }), detailBudget, 'NETEASE_SOURCE_DETAIL_TIMEOUT');
    detailSongs = detail.body && Array.isArray(detail.body.songs) ? detail.body.songs : [];
    privileges = detail.body && Array.isArray(detail.body.privileges) ? detail.body.privileges : [];
  } catch (err) {
    console.warn('[NeteaseSourceMatch] detail failed:', err.code || err.message);
  }
  const privilegeById = new Map(privileges.map(item => [String(item && item.id || ''), item]));
  const detailById = new Map(detailSongs.map(song => [String(song && song.id || ''), song]));
  const sourceDetail = detailById.get(sourceId) || searchById.get(sourceId) || null;
  const officialRecommendationId = String(sourceDetail && sourceDetail.noCopyrightRcmd && sourceDetail.noCopyrightRcmd.songId || '');
  if (officialRecommendationId && !detailById.has(officialRecommendationId) && !searchById.has(officialRecommendationId) && deadline - Date.now() >= 500) {
    try {
      const officialDetail = await promiseWithTimeout(song_detail({ ids: officialRecommendationId, cookie: userCookie }), Math.min(1000, Math.max(500, deadline - Date.now())), 'NETEASE_OFFICIAL_MATCH_DETAIL_TIMEOUT');
      const officialSongs = officialDetail.body && Array.isArray(officialDetail.body.songs) ? officialDetail.body.songs : [];
      const officialPrivileges = officialDetail.body && Array.isArray(officialDetail.body.privileges) ? officialDetail.body.privileges : [];
      officialSongs.forEach(song => detailById.set(String(song && song.id || ''), song));
      officialPrivileges.forEach(item => privilegeById.set(String(item && item.id || ''), item));
    } catch (err) {
      console.warn('[NeteaseSourceMatch] official alternate detail failed:', err.code || err.message);
    }
  }
  const source = mergeNeteaseSourceMatchSong(detailById.get(sourceId), searchById.get(sourceId), {
    ...hints,
    id: sourceId,
    name: title,
    artist,
  });
  const ranked = [];
  const candidateSeeds = searchSongs.slice();
  if (officialRecommendationId && !candidateSeeds.some(song => String(song && song.id || '') === officialRecommendationId)) {
    const officialSeed = detailById.get(officialRecommendationId) || { id: officialRecommendationId, name: title, ar: neteaseSourceMatchHintArtists(hints), dt: neteaseSourceMatchDurationMs(hints.duration) };
    candidateSeeds.unshift(officialSeed);
  }
  candidateSeeds.forEach(searchSong => {
    const candidateId = String(searchSong && searchSong.id || '');
    if (!candidateId || candidateId === sourceId) return;
    const candidate = mergeNeteaseSourceMatchSong(detailById.get(candidateId), searchSong, {});
    candidate.__privilege = privilegeById.get(candidateId) || searchSong.privilege || {};
    candidate.__officialSourceMatch = !!(officialRecommendationId && candidateId === officialRecommendationId);
    const score = neteaseSourceMatchCandidateScore(source, candidate);
    if (score < 0) return;
    ranked.push({
      song: mapSongRecord(candidate),
      score,
      fingerprintMatches: neteaseSourceMatchFingerprintCount(source, candidate),
      officialRecommendation: !!candidate.__officialSourceMatch,
      durationDiff: Math.abs(neteaseSourceMatchDurationMs(source.dt || source.duration) - neteaseSourceMatchDurationMs(candidate.dt || candidate.duration)),
    });
  });
  ranked.sort((a, b) => b.score - a.score || a.durationDiff - b.durationDiff || Number(b.song.popularity || 0) - Number(a.song.popularity || 0));
  const candidates = ranked.slice(0, NETEASE_SOURCE_MATCH_MAX_CANDIDATES);
  writeNeteaseSourceMatchCache(cacheKey, candidates);
  return candidates;
}

async function handleNeteaseAlbumDetail(id, limit) {
  const albumId = String(id || '').trim();
  const num = Math.max(10, Math.min(120, parseInt(limit || '80', 10) || 80));
  if (!albumId) return { provider: 'netease', error: 'MISSING_ALBUM_ID', album: null, songs: [] };
  const result = await album({ id: albumId, cookie: userCookie, timestamp: Date.now() });
  const body = result.body || result || {};
  const info = body.album || body.data && (body.data.album || body.data) || {};
  const rawSongs = Array.isArray(body.songs) ? body.songs : (Array.isArray(info.songs) ? info.songs : []);
  const artists = mapArtists(info.artists || info.ar || []);
  const songs = rawSongs
    .slice(0, num)
    .map(song => mapSongRecord(song))
    .filter(song => song && song.id);
  return {
    provider: 'netease',
    album: {
      provider: 'netease',
      id: info.id || albumId,
      albumId: info.id || albumId,
      name: info.name || '',
      artist: artists.map(a => a.name).join(' / ') || info.artist && info.artist.name || (songs[0] && songs[0].artist) || '',
      artists,
      cover: info.picUrl || info.coverUrl || '',
      releaseDate: info.publishTime || info.publishTime === 0 ? info.publishTime : '',
      trackCount: Number(info.size || info.trackCount || rawSongs.length) || songs.length,
    },
    songs,
    total: Number(info.size || info.trackCount || rawSongs.length) || songs.length,
  };
}

function mapDailyRecommendationSongs(raw) {
  return (Array.isArray(raw) ? raw : [])
    .map(mapSongRecord)
    .filter(song => song && song.id && song.name);
}

async function handleDiscoverHome() {
  const info = await getLoginInfo();
  const loggedIn = !!(info && info.loggedIn);
  if (!loggedIn) {
    return {
      loggedIn: false,
      user: null,
      dailySongs: [],
      dailySongTotal: 0,
      dailySongsComplete: true,
      playlists: [],
      podcasts: [],
      mode: 'starter',
      updatedAt: Date.now(),
    };
  }
  const tasks = [
    personalized({ limit: 8, cookie: userCookie, timestamp: Date.now() }),
    recommend_resource({ cookie: userCookie, timestamp: Date.now() }),
    recommend_songs({ cookie: userCookie, timestamp: Date.now() }),
  ];
  const result = await Promise.allSettled(tasks);

  const personalizedBody = result[0].status === 'fulfilled' && result[0].value && result[0].value.body || {};
  const publicPlaylists = (personalizedBody.result || personalizedBody.data || [])
    .map(pl => mapDiscoverPlaylist(pl, '推荐歌单'))
    .filter(pl => pl.id && pl.name)
    .slice(0, 8);

  let privatePlaylists = [];
  if (result[1].status === 'fulfilled' && result[1].value) {
    const body = result[1].value.body || {};
    const raw = body.recommend || body.data || [];
    privatePlaylists = (Array.isArray(raw) ? raw : [])
      .map(pl => mapDiscoverPlaylist(pl, '私人推荐'))
      .filter(pl => pl.id && pl.name)
      .slice(0, 6);
  }

  let dailySongs = [];
  if (result[2].status === 'fulfilled' && result[2].value) {
    const body = result[2].value.body || {};
    const raw = body.data && (body.data.dailySongs || body.data.recommend) || body.recommend || [];
    dailySongs = mapDailyRecommendationSongs(raw);
  }

  return {
    loggedIn,
    user: loggedIn ? { userId: info.userId, nickname: info.nickname || '', avatar: info.avatar || '' } : null,
    dailySongs,
    dailySongTotal: dailySongs.length,
    dailySongsComplete: true,
    playlists: privatePlaylists.concat(publicPlaylists).slice(0, 10),
    podcasts: [],
    updatedAt: Date.now(),
  };
}

const QQ_MUSICU_URL = 'https://u.y.qq.com/cgi-bin/musicu.fcg';
const QQ_SMARTBOX_URL = 'https://c.y.qq.com/splcloud/fcgi-bin/smartbox_new.fcg';
const QQ_HEADERS = {
  Referer: 'https://y.qq.com/',
  'User-Agent': UA,
};
const QQ_VIP_INFO_CACHE_TTL_MS = 2 * 60 * 1000;
const qqVipInfoCache = new Map();

function requestText(targetUrl, opts, body) {
  opts = opts || {};
  return new Promise((resolve, reject) => {
    const u = new URL(targetUrl);
    const lib = u.protocol === 'https:' ? https : http;
    const req = lib.request(u, {
      method: opts.method || 'GET',
      headers: opts.headers || {},
    }, response => {
      const chunks = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        if (response.statusCode >= 400) {
          const err = new Error('HTTP ' + response.statusCode);
          err.statusCode = response.statusCode;
          err.body = text;
          reject(err);
          return;
        }
        resolve(text);
      });
    });
    req.setTimeout(opts.timeoutMs || 10000, () => req.destroy(new Error('Request timeout')));
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

async function requestJson(targetUrl, opts, body) {
  const text = await requestText(targetUrl, opts, body);
  try {
    return JSON.parse(text);
  } catch (e) {
    const err = new Error('Invalid JSON from ' + targetUrl);
    err.cause = e;
    throw err;
  }
}

function clampNumber(value, min, max, fallback) {
  if (value === null || value === undefined || value === '') return fallback;
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function openMeteoWeatherLabel(code) {
  code = Number(code);
  if (code === 0) return '晴';
  if (code === 1 || code === 2) return '少云';
  if (code === 3) return '阴';
  if (code === 45 || code === 48) return '雾';
  if (code === 51 || code === 53 || code === 55) return '毛毛雨';
  if (code === 56 || code === 57) return '冻雨';
  if (code === 61 || code === 63 || code === 65) return '雨';
  if (code === 66 || code === 67) return '冻雨';
  if (code === 71 || code === 73 || code === 75 || code === 77) return '雪';
  if (code === 80 || code === 81 || code === 82) return '阵雨';
  if (code === 85 || code === 86) return '阵雪';
  if (code === 95 || code === 96 || code === 99) return '雷雨';
  return '天气';
}

function buildWeatherMood(weather, date) {
  const now = date || new Date();
  const hour = now.getHours();
  const code = Number(weather && weather.weatherCode);
  const temp = Number(weather && weather.temperature);
  const apparent = Number(weather && weather.apparentTemperature);
  const rain = Number(weather && weather.precipitation) || 0;
  const humidity = Number(weather && weather.humidity) || 0;
  const wind = Number(weather && weather.windSpeed) || 0;
  const isNight = weather && weather.isDay === 0 || hour < 6 || hour >= 20;
  const isMorning = hour >= 5 && hour < 11;
  const isDusk = hour >= 17 && hour < 20;
  const isRain = rain > 0 || [51, 53, 55, 56, 57, 61, 63, 65, 66, 67, 80, 81, 82, 95, 96, 99].includes(code);
  const isSnow = [71, 73, 75, 77, 85, 86].includes(code);
  const isCloud = [2, 3, 45, 48].includes(code);
  const isStorm = [95, 96, 99].includes(code);
  const feels = Number.isFinite(apparent) ? apparent : temp;

  let mood = {
    key: 'clear',
    title: '晴朗电台',
    tagline: '让节奏亮一点，像窗边的光',
    energy: 0.62,
    warmth: 0.58,
    focus: 0.48,
    melancholy: 0.24,
    keywords: ['轻快 华语', 'city pop', 'indie pop', 'chill pop', '阳光 歌单'],
  };
  if (isStorm) {
    mood = {
      key: 'storm',
      title: '雷雨电台',
      tagline: '低频更厚，适合把世界关小一点',
      energy: 0.46,
      warmth: 0.34,
      focus: 0.66,
      melancholy: 0.62,
      keywords: ['暗色 R&B', 'trip hop', '夜晚 电子', '氛围 摇滚', '雨夜 歌单'],
    };
  } else if (isRain) {
    mood = {
      key: 'rain',
      title: '雨天电台',
      tagline: '留一点潮湿的空间给旋律',
      energy: 0.38,
      warmth: 0.42,
      focus: 0.64,
      melancholy: 0.66,
      keywords: ['雨天 R&B', 'lofi rainy', '华语 慢歌', 'dream pop', '雨夜 歌单'],
    };
  } else if (isSnow || feels <= 3) {
    mood = {
      key: 'snow',
      title: '冷空气电台',
      tagline: '干净、慢速、带一点冬天的颗粒感',
      energy: 0.34,
      warmth: 0.28,
      focus: 0.72,
      melancholy: 0.54,
      keywords: ['冬天 民谣', 'ambient piano', '日系 冬天', 'indie folk', '安静 歌单'],
    };
  } else if (feels >= 31 || humidity >= 78) {
    mood = {
      key: 'humid',
      title: '闷热电台',
      tagline: '降低密度，留出一点呼吸',
      energy: 0.48,
      warmth: 0.76,
      focus: 0.46,
      melancholy: 0.30,
      keywords: ['夏日 chill', 'bossa nova', 'city pop 夏天', '轻电子', '海边 歌单'],
    };
  } else if (isCloud) {
    mood = {
      key: 'cloudy',
      title: '阴天电台',
      tagline: '不急着明亮，先让声音变软',
      energy: 0.40,
      warmth: 0.46,
      focus: 0.58,
      melancholy: 0.52,
      keywords: ['阴天 华语', 'indie rock mellow', 'neo soul', 'chillhop', '独立 民谣'],
    };
  }

  if (isNight) {
    mood.key += '-night';
    mood.title = mood.key.startsWith('clear') ? '夜色电台' : mood.title.replace('电台', '夜听');
    mood.tagline = '音量放低一点，让夜色参与编曲';
    mood.energy = Math.min(mood.energy, 0.42);
    mood.focus = Math.max(mood.focus, 0.68);
    mood.melancholy = Math.max(mood.melancholy, 0.52);
    mood.keywords = ['夜晚 R&B', 'late night jazz', 'ambient', 'lofi sleep', '夜跑 歌单'].concat(mood.keywords.slice(0, 3));
  } else if (isMorning) {
    mood.title = mood.key.startsWith('rain') ? '雨晨电台' : '早晨电台';
    mood.energy = Math.max(mood.energy, 0.52);
    mood.keywords = ['早晨 通勤', 'morning acoustic', '清晨 indie', '轻快 华语'].concat(mood.keywords.slice(0, 3));
  } else if (isDusk) {
    mood.title = mood.key.startsWith('rain') ? '黄昏雨声' : '黄昏电台';
    mood.melancholy = Math.max(mood.melancholy, 0.48);
    mood.keywords = ['黄昏 city pop', '日落 歌单', '落日飞车', 'soul pop'].concat(mood.keywords.slice(0, 3));
  }

  if (wind >= 28) {
    mood.energy = Math.max(mood.energy, 0.56);
    mood.keywords = ['公路 摇滚', 'windy day playlist'].concat(mood.keywords.slice(0, 4));
  }
  mood.keywords = Array.from(new Set(mood.keywords)).slice(0, 7);
  return mood;
}

async function resolveOpenMeteoLocation(query) {
  const raw = String(query || '').trim();
  if (!raw) return WEATHER_DEFAULT_LOCATION;
  const u = new URL(OPEN_METEO_GEOCODE_URL);
  u.searchParams.set('name', raw);
  u.searchParams.set('count', '1');
  u.searchParams.set('language', 'zh');
  u.searchParams.set('format', 'json');
  const body = await requestJson(u.toString(), { headers: { 'User-Agent': UA } });
  const first = body && Array.isArray(body.results) && body.results[0];
  if (!first) return { ...WEATHER_DEFAULT_LOCATION, query: raw, fallback: true };
  return {
    name: first.name || raw,
    country: first.country || '',
    admin1: first.admin1 || '',
    latitude: first.latitude,
    longitude: first.longitude,
    timezone: first.timezone || 'auto',
  };
}

async function fetchOpenMeteoWeather(params) {
  params = params || {};
  let location;
  const lat = clampNumber(params.lat, -90, 90, NaN);
  const lon = clampNumber(params.lon, -180, 180, NaN);
  if (Number.isFinite(lat) && Number.isFinite(lon)) {
    location = {
      name: String(params.city || params.name || '当前位置').trim() || '当前位置',
      country: '',
      latitude: lat,
      longitude: lon,
      timezone: params.timezone || 'auto',
    };
  } else {
    location = await resolveOpenMeteoLocation(params.city || params.q || params.location);
  }
  const u = new URL(OPEN_METEO_FORECAST_URL);
  u.searchParams.set('latitude', String(location.latitude));
  u.searchParams.set('longitude', String(location.longitude));
  u.searchParams.set('current', 'temperature_2m,relative_humidity_2m,apparent_temperature,is_day,precipitation,rain,showers,snowfall,weather_code,cloud_cover,wind_speed_10m,wind_gusts_10m');
  u.searchParams.set('hourly', 'precipitation_probability,weather_code,temperature_2m');
  u.searchParams.set('forecast_days', '1');
  u.searchParams.set('timezone', location.timezone || 'auto');
  const body = await requestJson(u.toString(), { headers: { 'User-Agent': UA } });
  const cur = body && body.current || {};
  const weather = {
    provider: 'open-meteo',
    location: {
      name: location.name,
      country: location.country || '',
      admin1: location.admin1 || '',
      latitude: location.latitude,
      longitude: location.longitude,
      timezone: body.timezone || location.timezone || '',
      fallback: !!location.fallback,
    },
    label: openMeteoWeatherLabel(cur.weather_code),
    weatherCode: Number(cur.weather_code),
    temperature: Number(cur.temperature_2m),
    apparentTemperature: Number(cur.apparent_temperature),
    humidity: Number(cur.relative_humidity_2m),
    precipitation: Number(cur.precipitation || cur.rain || cur.showers || cur.snowfall || 0),
    cloudCover: Number(cur.cloud_cover),
    windSpeed: Number(cur.wind_speed_10m),
    windGusts: Number(cur.wind_gusts_10m),
    isDay: Number(cur.is_day),
    time: cur.time || '',
    updatedAt: Date.now(),
  };
  weather.mood = buildWeatherMood(weather);
  return weather;
}

async function fetchIpWeatherLocation() {
  const u = new URL(WEATHER_IP_LOCATION_URL);
  u.searchParams.set('fields', 'status,message,country,regionName,city,lat,lon,timezone,query');
  u.searchParams.set('lang', 'zh-CN');
  const body = await requestJson(u.toString(), { headers: { 'User-Agent': UA } });
  if (!body || body.status !== 'success' || !Number.isFinite(Number(body.lat)) || !Number.isFinite(Number(body.lon))) {
    const err = new Error(body && body.message || 'IP_LOCATION_FAILED');
    err.body = body;
    throw err;
  }
  return {
    provider: 'ip-api',
    city: body.city || WEATHER_DEFAULT_LOCATION.name,
    region: body.regionName || '',
    country: body.country || '',
    latitude: Number(body.lat),
    longitude: Number(body.lon),
    timezone: body.timezone || 'auto',
    ip: body.query || '',
  };
}

function weatherRadioSeedQueries(mood) {
  const key = String(mood && mood.key || '');
  if (key.includes('rain') || key.includes('storm')) return ['陈奕迅 阴天快乐', '周杰伦 雨下一整晚', '孙燕姿 遇见', '林宥嘉 说谎', '毛不易 消愁'];
  if (key.includes('snow') || key.includes('cloudy')) return ['陈奕迅 好久不见', '莫文蔚 阴天', '李健 贝加尔湖畔', '朴树 平凡之路', '蔡健雅 达尔文'];
  if (key.includes('humid')) return ['落日飞车 My Jinji', '告五人 爱人错过', '夏日入侵企画 想去海边', '陈绮贞 旅行的意义', '王若琳 Lost in Paradise'];
  if (key.includes('night')) return ['方大同 特别的人', '陶喆 爱很简单', 'Frank Ocean Pink + White', '林忆莲 夜太黑', "Norah Jones Don't Know Why"];
  return ['孙燕姿 天黑黑', '周杰伦 晴天', '五月天 温柔', '陈奕迅 稳稳的幸福', '王菲'];
}

function fallbackWeatherForRadio(params, err) {
  params = params || {};
  const name = String(params.city || params.q || params.location || WEATHER_DEFAULT_LOCATION.name).trim() || WEATHER_DEFAULT_LOCATION.name;
  return {
    provider: 'open-meteo',
    location: {
      name,
      country: '',
      admin1: '',
      latitude: null,
      longitude: null,
      timezone: params.timezone || WEATHER_DEFAULT_LOCATION.timezone,
      fallback: true,
    },
    label: '天气暂不可用',
    weatherCode: null,
    temperature: null,
    apparentTemperature: null,
    humidity: null,
    precipitation: null,
    cloudCover: null,
    windSpeed: null,
    windGusts: null,
    isDay: null,
    time: '',
    updatedAt: Date.now(),
    error: err && err.message || '',
    mood: {
      key: 'fallback',
      title: '临时电台',
      tagline: '天气暂时没有回来，先放一组稳妥的歌',
      energy: 0.54,
      warmth: 0.55,
      focus: 0.55,
      melancholy: 0.35,
      keywords: ['华语 流行', 'indie pop', 'city pop', '轻快 歌单', 'chill pop'],
    },
  };
}

function uniqueSongsByKey(songs) {
  const seen = new Set();
  const out = [];
  (songs || []).forEach(song => {
    const key = String(song && (song.id || song.name + '|' + song.artist) || '').trim();
    if (!key || seen.has(key)) return;
    seen.add(key);
    out.push(song);
  });
  return out;
}

function tagWeatherPoolSongs(songs, source) {
  return (songs || []).map(song => ({ ...song, weatherSource: source }));
}

async function fetchWeatherPlaylistSongs(playlist, limit) {
  const id = playlist && playlist.id;
  if (!id) return [];
  let rawTracks = [];
  try {
    if (typeof playlist_track_all === 'function') {
      const all = await playlist_track_all({ id, limit: limit || 36, offset: 0, cookie: userCookie, timestamp: Date.now() });
      rawTracks = (all.body && (all.body.songs || all.body.tracks)) || [];
    }
  } catch (e) {
    console.warn('[WeatherRadio] playlist_track_all failed:', playlist && playlist.name, e.message);
  }
  if (!rawTracks.length && typeof playlist_detail === 'function') {
    try {
      const detail = await playlist_detail({ id, s: 0, cookie: userCookie, timestamp: Date.now() });
      const pl = (detail.body && detail.body.playlist) || {};
      rawTracks = pl.tracks || [];
    } catch (e) {
      console.warn('[WeatherRadio] playlist_detail failed:', playlist && playlist.name, e.message);
    }
  }
  return rawTracks.map(mapSongRecord).filter(song => song.id && song.name).slice(0, limit || 36);
}

const NETEASE_PLAYLIST_SYNC_PAGE_SIZE = 200;
const NETEASE_PLAYLIST_SYNC_MAX_PAGES = 80;
const NETEASE_TRACK_SYNC_PAGE_SIZE = 500;
const NETEASE_TRACK_SYNC_MAX_PAGES = 80;
const NETEASE_TRACK_STREAM_PAGE_SIZE = 200;
const NETEASE_PLAYLIST_TRACK_INDEX_TTL_MS = 10 * 60 * 1000;
const NETEASE_PLAYLIST_TRACK_INDEX_MAX_ENTRIES = 8;
const neteasePlaylistTrackIndexCache = new Map();
const neteasePlaylistTrackIndexInflight = new Map();

// 已收藏曲目 id 集合的缓存（按 userId）。
// 索引接口算一次，专辑详情直接读 —— 避免每打开一张专辑就重扫个人库，
// 也避免把几百个 id 塞进 URL。
const neteaseSavedSongCache = { userId: '', ids: null, at: 0 };
const NETEASE_SAVED_TTL_MS = 5 * 60 * 1000;

// 网易云资料库艺人的内存缓存（按 userId）。
// 首次构建要遍历个人库并逐位取头像，代价不小；构建完就缓存，之后秒回。
const neteaseArtistsCache = (function () {
  const map = new Map();
  const TTL = 30 * 60 * 1000;
  return {
    get: function (uid) {
      const k = String(uid || '');
      const hit = map.get(k);
      if (!hit) return null;
      if (Date.now() - hit.at > TTL) { map.delete(k); return null; }
      return hit.payload;
    },
    set: function (uid, payload) {
      map.set(String(uid || ''), { at: Date.now(), payload: payload });
    },
  };
})();

function rememberNeteaseSavedSongs(userId, ids) {
  neteaseSavedSongCache.userId = String(userId || '');
  neteaseSavedSongCache.ids = new Set(ids || []);
  neteaseSavedSongCache.at = Date.now();
}

function recallNeteaseSavedSongs(userId) {
  const uid = String(userId || '');
  if (!uid || neteaseSavedSongCache.userId !== uid || !neteaseSavedSongCache.ids) return null;
  if (Date.now() - neteaseSavedSongCache.at > NETEASE_SAVED_TTL_MS) return null;
  return neteaseSavedSongCache.ids;
}

function mapNeteasePlaylistMeta(pl, fallbackId) {
  pl = pl || {};
  return {
    id: pl.id || fallbackId,
    name: pl.name || '',
    cover: pl.coverImgUrl || pl.cover || '',
    trackCount: pl.trackCount || pl.track_count || 0,
    playCount: pl.playCount || pl.play_count || 0,
    creator: (pl.creator && pl.creator.nickname) || pl.creatorNickname || '',
    subscribed: !!pl.subscribed,
    specialType: pl.specialType || 0,
  };
}

function mergeUniqueNeteasePlaylists(target, incoming, seen) {
  (incoming || []).forEach(pl => {
    const id = String(pl && pl.id || '').trim();
    if (!id || seen.has(id)) return;
    seen.add(id);
    target.push(pl);
  });
}

async function fetchAllNeteaseUserPlaylists(uid, maxItems) {
  const playlists = [];
  const seen = new Set();
  let offset = 0;
  let total = 0;
  for (let page = 0; page < NETEASE_PLAYLIST_SYNC_MAX_PAGES; page += 1) {
    const r = await user_playlist({
      uid,
      limit: NETEASE_PLAYLIST_SYNC_PAGE_SIZE,
      offset,
      cookie: userCookie,
      timestamp: Date.now(),
    });
    const body = r.body || r || {};
    const raw = Array.isArray(body.playlist) ? body.playlist : [];
    total = Number(body.total || body.count || total) || total;
    mergeUniqueNeteasePlaylists(playlists, raw, seen);
    if (maxItems && playlists.length >= maxItems) break;
    if (!raw.length || raw.length < NETEASE_PLAYLIST_SYNC_PAGE_SIZE) break;
    if (total && playlists.length >= total) break;
    offset += NETEASE_PLAYLIST_SYNC_PAGE_SIZE;
  }
  return maxItems ? playlists.slice(0, maxItems) : playlists;
}

async function fetchNeteaseUserPlaylistsPage(uid, limit, offset) {
  limit = Math.max(1, Math.min(NETEASE_PLAYLIST_SYNC_PAGE_SIZE, parseInt(limit || '48', 10) || 48));
  offset = Math.max(0, parseInt(offset || '0', 10) || 0);
  const r = await user_playlist({
    uid,
    limit,
    offset,
    cookie: userCookie,
    timestamp: Date.now(),
  });
  const body = r.body || r || {};
  const playlists = Array.isArray(body.playlist) ? body.playlist : [];
  const total = Math.max(Number(body.total || body.count || 0) || 0, offset + playlists.length);
  const nextOffset = offset + playlists.length;
  return {
    playlists,
    total,
    offset,
    limit,
    nextOffset,
    hasMore: total ? nextOffset < total : playlists.length >= limit,
  };
}

function neteaseRawTrackKey(track, fallback) {
  track = track || {};
  const privilege = track.privilege || {};
  const album = track.al || track.album || {};
  return String(
    track.id ||
    track.songId ||
    track.resourceId ||
    privilege.id ||
    ((track.name || '') + '|' + (album.id || album.name || '') + '|' + fallback)
  );
}

function mergeUniqueNeteaseTracks(target, incoming, seen) {
  let added = 0;
  (incoming || []).forEach((track, index) => {
    const key = neteaseRawTrackKey(track, target.length + ':' + index);
    if (!key || seen.has(key)) return;
    seen.add(key);
    target.push(track);
    added += 1;
  });
  return added;
}

async function fetchNeteasePlaylistDetailMeta(id) {
  if (typeof playlist_detail !== 'function') return { playlistMeta: { id, name: '', cover: '', trackCount: 0 }, tracks: [] };
  const detail = await playlist_detail({ id, s: 0, cookie: userCookie, timestamp: Date.now() });
  const pl = (detail.body && detail.body.playlist) || {};
  return { playlistMeta: mapNeteasePlaylistMeta(pl, id), tracks: Array.isArray(pl.tracks) ? pl.tracks : [] };
}

function pruneNeteasePlaylistTrackIndexCache() {
  const now = Date.now();
  for (const [key, entry] of neteasePlaylistTrackIndexCache.entries()) {
    if (!entry || now - entry.updatedAt > NETEASE_PLAYLIST_TRACK_INDEX_TTL_MS) {
      neteasePlaylistTrackIndexCache.delete(key);
    }
  }
  while (neteasePlaylistTrackIndexCache.size > NETEASE_PLAYLIST_TRACK_INDEX_MAX_ENTRIES) {
    const oldestKey = neteasePlaylistTrackIndexCache.keys().next().value;
    if (oldestKey == null) break;
    neteasePlaylistTrackIndexCache.delete(oldestKey);
  }
}

function invalidateNeteasePlaylistTrackIndex(id) {
  const key = String(id || '');
  if (key) neteasePlaylistTrackIndexCache.delete(key);
}

async function fetchNeteasePlaylistTrackIndex(id) {
  const key = String(id || '');
  if (!key || typeof playlist_detail !== 'function') return null;
  pruneNeteasePlaylistTrackIndexCache();
  const cached = neteasePlaylistTrackIndexCache.get(key);
  if (cached && Date.now() - cached.updatedAt <= NETEASE_PLAYLIST_TRACK_INDEX_TTL_MS) {
    neteasePlaylistTrackIndexCache.delete(key);
    neteasePlaylistTrackIndexCache.set(key, cached);
    return cached;
  }
  if (neteasePlaylistTrackIndexInflight.has(key)) return neteasePlaylistTrackIndexInflight.get(key);
  const pending = (async () => {
    const detail = await playlist_detail({ id, s: 0, cookie: userCookie, timestamp: Date.now() });
    const pl = (detail.body && detail.body.playlist) || {};
    const rawIds = Array.isArray(pl.trackIds) && pl.trackIds.length ? pl.trackIds : (pl.tracks || []);
    const trackIds = rawIds.map(item => item && (item.id || item.songId || item.trackId)).filter(Boolean);
    const entry = {
      playlistMeta: mapNeteasePlaylistMeta(pl, id),
      trackIds,
      updatedAt: Date.now(),
    };
    if (!entry.playlistMeta.trackCount) entry.playlistMeta.trackCount = trackIds.length;
    neteasePlaylistTrackIndexCache.set(key, entry);
    pruneNeteasePlaylistTrackIndexCache();
    return entry;
  })().finally(() => {
    neteasePlaylistTrackIndexInflight.delete(key);
  });
  neteasePlaylistTrackIndexInflight.set(key, pending);
  return pending;
}

async function fetchAllNeteasePlaylistTracks(id) {
  let playlistMeta = { id, name: '', cover: '', trackCount: 0 };
  let detailTracks = [];
  try {
    const detail = await fetchNeteasePlaylistDetailMeta(id);
    playlistMeta = detail.playlistMeta || playlistMeta;
    detailTracks = detail.tracks || [];
  } catch (err) {
    console.warn('[PlaylistTracks] playlist_detail meta failed:', err.message);
  }

  const rawTracks = [];
  const seen = new Set();
  const expectedTotal = Number(playlistMeta.trackCount || 0) || 0;

  if (typeof playlist_track_all === 'function') {
    let offset = 0;
    for (let page = 0; page < NETEASE_TRACK_SYNC_MAX_PAGES; page += 1) {
      try {
        const all = await playlist_track_all({
          id,
          limit: NETEASE_TRACK_SYNC_PAGE_SIZE,
          offset,
          cookie: userCookie,
          timestamp: Date.now(),
        });
        const body = all.body || all || {};
        const rows = (body.songs || body.tracks || []);
        const added = mergeUniqueNeteaseTracks(rawTracks, rows, seen);
        if (!rows.length || !added) break;
        if (expectedTotal && rawTracks.length >= expectedTotal) break;
        if (!expectedTotal && rows.length < NETEASE_TRACK_SYNC_PAGE_SIZE) break;
        offset += NETEASE_TRACK_SYNC_PAGE_SIZE;
      } catch (err) {
        console.warn('[PlaylistTracks] playlist_track_all page failed:', id, offset, err.message);
        break;
      }
    }
  }

  if (!rawTracks.length && detailTracks.length) {
    mergeUniqueNeteaseTracks(rawTracks, detailTracks, seen);
  }

  return { playlistMeta, rawTracks };
}

async function fetchNeteasePlaylistTracksPage(id, limit, offset) {
  limit = Math.max(1, Math.min(NETEASE_TRACK_STREAM_PAGE_SIZE, parseInt(limit || '48', 10) || 48));
  offset = Math.max(0, parseInt(offset || '0', 10) || 0);
  let rawTracks = [];
  let playlistMeta = { id, name: '', cover: '', trackCount: 0 };
  let total = 0;
  let requestedCount = 0;
  try {
    const index = await fetchNeteasePlaylistTrackIndex(id);
    if (index && index.trackIds && index.trackIds.length) {
      playlistMeta = index.playlistMeta || playlistMeta;
      total = index.trackIds.length;
      const pageIds = index.trackIds.slice(offset, offset + limit);
      requestedCount = pageIds.length;
      if (pageIds.length) {
        const detail = await song_detail({ ids: pageIds.join(','), cookie: userCookie, timestamp: Date.now() });
        const body = detail.body || detail || {};
        const rows = body.songs || body.tracks || [];
        const byId = new Map(rows.map(track => [String(track && track.id || ''), track]));
        rawTracks = pageIds.map(trackId => byId.get(String(trackId))).filter(Boolean);
      }
    }
  } catch (err) {
    console.warn('[PlaylistTracks] cached track index failed:', id, offset, err.message);
  }
  if (!requestedCount && !rawTracks.length && typeof playlist_track_all === 'function') {
    const page = await playlist_track_all({ id, limit, offset, cookie: userCookie, timestamp: Date.now() });
    const body = page.body || page || {};
    rawTracks = body.songs || body.tracks || [];
    requestedCount = rawTracks.length;
    total = Number(body.total || body.count || body.songCount || body.trackCount || 0) || 0;
  }
  if (!rawTracks.length && !requestedCount && typeof playlist_detail === 'function') {
    try {
      const detail = await fetchNeteasePlaylistDetailMeta(id);
      playlistMeta = detail.playlistMeta || playlistMeta;
      total = Math.max(total, Number(playlistMeta.trackCount || 0) || 0);
      if (!rawTracks.length) rawTracks = (detail.tracks || []).slice(offset, offset + limit);
    } catch (err) {
      console.warn('[PlaylistTracks] paged metadata failed:', id, err.message);
    }
  }
  if (!playlistMeta.trackCount && total) playlistMeta.trackCount = total;
  const nextOffset = offset + Math.max(requestedCount, rawTracks.length);
  return {
    playlistMeta,
    rawTracks,
    total,
    offset,
    limit,
    nextOffset,
    hasMore: total ? nextOffset < total : rawTracks.length >= limit,
  };
}

async function filterLikelyPlayableWeatherSongs(songs) {
  const source = uniqueSongsByKey(songs)
    .filter(song => song && song.name && song.id && !isLowSignalWeatherSong(song))
    .slice(0, 24);
  const playable = [];
  const fallback = source.slice(0, 24);
  for (let i = 0; i < source.length; i += 4) {
    const chunk = source.slice(i, i + 4);
    const settled = await Promise.allSettled(chunk.map(async song => {
      const info = await handleSongUrl(song.id, { loggedIn: !!userCookie }, 'standard');
      return info && info.url ? song : null;
    }));
    settled.forEach((result, idx) => {
      if (result.status === 'fulfilled' && result.value) playable.push(result.value);
      else if (result.status === 'rejected') console.warn('[WeatherRadio] playable probe failed:', chunk[idx] && chunk[idx].name, result.reason && result.reason.message);
    });
    if (playable.length >= 12) break;
  }
  return (playable.length ? playable : fallback).slice(0, 24);
}

function isLowSignalWeatherSong(song) {
  const text = String([
    song && song.name,
    song && song.artist,
    song && song.album,
  ].filter(Boolean).join(' ')).toLowerCase();
  if (!text) return true;
  if (/(^|[\s\-_/（(])ai(?:\s*(歌|歌曲|音乐|cover|翻唱|生成|作曲|演唱|女声|男声)|$|[\s\-_/）)])/i.test(text)) return true;
  if (/suno|udio|人工智能|生成歌曲|ai歌曲|虚拟歌手|测试音频|demo|beat\s*maker/i.test(text)) return true;
  if (/翻自|翻唱|cover|remix|伴奏|纯音乐|钢琴|dj|live\s*版|live版|唯美钢琴|karaoke|instrumental/i.test(text)) return true;
  if (/白噪音|雨声|睡眠|助眠|冥想|疗愈频率|环境音|自然声音|asmr/i.test(text)) return true;
  if (/[（(](r&b|lofi|jazz|dj|edm|trap|remix|伴奏|纯音乐|钢琴|电子|治愈|古风|女声|男声|英文|中文版|抖音|ai)[）)]/i.test(text)) return true;
  if (/^(纯音乐|轻音乐|治愈系|放松|睡眠|雨天|阴天|夜晚|夏日|海边)$/i.test(String(song.name || '').trim())) return true;
  return false;
}

function scoreWeatherSong(song, mood) {
  const text = String((song && song.name || '') + ' ' + (song && song.artist || '') + ' ' + (song && song.album || '')).toLowerCase();
  let score = 0;
  if (song && song.cover) score += 4;
  if (song && song.duration) score += 2;
  if (song && song.weatherSource === 'daily') score += 6;
  if (song && song.weatherSource === 'private') score += 4;
  if (/周杰伦|陈奕迅|孙燕姿|五月天|王菲|陶喆|方大同|林宥嘉|蔡健雅|莫文蔚|李健|毛不易|告五人|落日飞车|陈绮贞|朴树/.test(text)) score += 10;
  const key = String(mood && mood.key || '');
  if (key.includes('rain') && /雨|阴|夜|慢|r&b|soul|陈奕迅|林宥嘉|孙燕姿/.test(text)) score += 5;
  if (key.includes('humid') && /夏|海|city|pop|落日|告五人|方大同|陶喆/.test(text)) score += 5;
  if (key.includes('night') && /夜|moon|jazz|soul|r&b|方大同|陶喆|王菲/.test(text)) score += 5;
  if (key.includes('cloudy') && /阴|民谣|indie|陈绮贞|朴树|李健/.test(text)) score += 5;
  return score;
}

function weatherArtistKey(song) {
  const raw = String(song && song.artist || song && song.name || '').split(/\s*\/\s*|、|,|&/)[0] || '';
  return raw.trim().toLowerCase() || 'unknown';
}

function weatherTitleKey(song) {
  return String(song && song.name || '')
    .toLowerCase()
    .replace(/[（(][^）)]*[）)]/g, '')
    .replace(/[\s._\-·'’"“”「」《》:：/\\|]+/g, '')
    .trim();
}

function uniqueWeatherTitles(sorted) {
  const seen = new Set();
  const out = [];
  (sorted || []).forEach(song => {
    const key = weatherTitleKey(song);
    if (key && seen.has(key)) return;
    if (key) seen.add(key);
    out.push(song);
  });
  return out;
}

function diversifyWeatherSongs(sorted, artistLimit) {
  const primary = [];
  const deferred = [];
  const counts = new Map();
  (sorted || []).forEach(song => {
    const key = weatherArtistKey(song);
    const count = counts.get(key) || 0;
    if (count < artistLimit) {
      primary.push(song);
      counts.set(key, count + 1);
    } else {
      deferred.push(song);
    }
  });
  return primary.length >= 8 ? primary : primary.concat(deferred.slice(0, 8 - primary.length));
}

function orderWeatherSongs(songs, mood) {
  const sorted = uniqueSongsByKey(songs)
    .filter(song => song && song.name && song.id && !isLowSignalWeatherSong(song))
    .sort((a, b) => scoreWeatherSong(b, mood) - scoreWeatherSong(a, mood));
  return diversifyWeatherSongs(uniqueWeatherTitles(sorted), 2);
}

async function buildWeatherRadio(params) {
  let weather;
  try {
    weather = await fetchOpenMeteoWeather(params);
  } catch (e) {
    console.warn('[WeatherRadio] weather provider failed, using fallback radio:', e.message);
    weather = fallbackWeatherForRadio(params, e);
  }
  const queries = weatherRadioSeedQueries(weather.mood);
  let songs = [];
  const settled = await Promise.allSettled(queries.slice(0, 4).map(q => handleSearch(q, 6)));
  settled.forEach(result => {
    if (result.status === 'fulfilled' && Array.isArray(result.value)) songs = songs.concat(result.value);
  });
  if (songs.length < 10 && weather.mood && Array.isArray(weather.mood.keywords)) {
    const more = await Promise.allSettled(weather.mood.keywords.slice(0, 2).map(q => handleSearch(q, 6)));
    more.forEach(result => {
      if (result.status === 'fulfilled' && Array.isArray(result.value)) songs = songs.concat(result.value);
    });
  }
  songs = orderWeatherSongs(songs, weather.mood);
  return {
    ok: true,
    weather,
    radio: {
      title: weather.mood.title,
      subtitle: weather.mood.tagline,
      seedQueries: queries.slice(0, 4),
      songs: songs.slice(0, 18),
      updatedAt: Date.now(),
    },
  };
}

function parseJSONText(text) {
  const raw = String(text || '').trim();
  const json = raw.replace(/^callback\(([\s\S]*)\);?$/, '$1');
  return JSON.parse(json);
}

async function qqMusicRequest(payload, opts) {
  opts = opts || {};
  const body = JSON.stringify(payload);
  const headers = {
    ...QQ_HEADERS,
    'Content-Type': 'application/json;charset=UTF-8',
    'Content-Length': Buffer.byteLength(body),
  };
  if (opts.cookie && qqCookie) headers.Cookie = qqCookie;
  const text = await requestText(QQ_MUSICU_URL, {
    method: 'POST',
    headers,
    timeoutMs: opts.timeoutMs,
  }, body);
  return parseJSONText(text);
}

function qqVipObjectLooksExpired(obj) {
  return qqVipObjectLooksExpiredStrict(obj);
}

function normalizeQQVipPayload(payload, fallback) {
  return normalizeQQVipPayloadStrict(payload, fallback || {});
}

function withQQVipSyncState(info, probeAvailable) {
  info = info || {};
  const authIncomplete = !!(info.loggedIn && !info.playbackKeyReady);
  const membershipUnknown = !!(info.loggedIn && info.membershipKnown !== true);
  const stalePositive = !!(info.loggedIn && info.membershipStale && info.isVip);
  const membershipStale = !!(info.loggedIn && (
    authIncomplete
    || membershipUnknown
    || stalePositive
    || (info.profileUnavailable && !probeAvailable)
  ));
  const normalized = {
    ...info,
    membershipStale,
    authorizationIncomplete: authIncomplete,
    vipSyncState: authIncomplete
      ? 'authorization_incomplete'
      : (stalePositive ? 'stale_positive' : (membershipUnknown ? 'unknown' : (probeAvailable ? 'checked' : (membershipStale ? 'stale' : 'profile')))),
  };
  return {
    ...normalized,
    membershipRights: qqVipEntitlementRights(normalized),
  };
}

function mergeQQVipStatus(info, vip, source) {
  info = info || {};
  const profilePositive = !!(
    info.isVip ||
    info.isSvip ||
    info.vipLevel === 'vip' ||
    info.vipLevel === 'svip' ||
    Number(info.vipType || 0) > 0 ||
    Number(info.svipType || 0) > 0
  );
  const probeKnown = !!(vip && vip.resolved && vip.membershipKnown !== false);
  if (!probeKnown) {
    return withQQVipSyncState({
      ...info,
      vipCheckedAt: Date.now(),
      vipProbeAvailable: false,
      vipSource: info.vipSource || 'profile',
    }, false);
  }
  // A profile positive only survives an incomplete/conflicting probe. A
  // current-account negative quorum is authoritative and must downgrade now.
  if (profilePositive && !vip.isVip && vip.authoritativeNegative !== true) {
    return withQQVipSyncState({
      ...info,
      membershipKnown: true,
      vipCheckedAt: Date.now(),
      vipProbeAvailable: true,
      vipEvidenceConflict: true,
      vipSource: info.vipSource || 'qq-profile-vip',
    }, true);
  }
  if (info.loggedIn && info.playbackKeyReady === false && !vip.isVip) {
    return withQQVipSyncState({
      ...info,
      vipCheckedAt: Date.now(),
      vipProbeAvailable: false,
      vipSource: source || vip.vipSource || info.vipSource || 'qq-vip-probe-untrusted',
    }, false);
  }
  return withQQVipSyncState({
    ...info,
    vipType: vip.vipType || 0,
    svipType: vip.svipType || 0,
    vipLevel: vip.vipLevel || 'none',
    isVip: !!vip.isVip,
    isSvip: !!vip.isSvip,
    vipLabel: vip.vipLabel || (vip.isVip ? 'VIP' : '无VIP'),
    membershipKnown: true,
    membershipStale: !!vip.membershipStale,
    vipEvidenceConflict: !!vip.vipEvidenceConflict,
    probeDecision: vip.probeDecision || '',
    authoritativeNegative: vip.authoritativeNegative === true,
    probeIncomplete: vip.probeIncomplete === true,
    negativeProbeCount: Math.max(0, Number(vip.negativeProbeCount) || 0),
    negativeQuorum: Math.max(0, Number(vip.negativeQuorum) || 0),
    staleUntil: Number(vip.staleUntil) || 0,
    expiresAt: Number(vip.expiresAt) || 0,
    vipCheckedAt: Date.now(),
    vipProbeAvailable: true,
    vipSource: source || vip.vipSource || 'qq-vip-probe',
  }, true);
}

async function fetchQQVipStatus(cookieObj, opts) {
  opts = opts || {};
  cookieObj = cookieObj || qqCookieObject();
  const uin = qqCookieUin(cookieObj);
  const musicKey = qqCookiePlaybackKey(cookieObj);
  if (!uin || !musicKey) return null;
  const cacheKey = qqVipSessionCacheKey(uin, musicKey, cookieObj);
  const cached = cacheKey ? qqVipInfoCache.get(cacheKey) : null;
  if (!opts.force && cached && Date.now() < cached.expiresAt) return cached.value;
  const comm = { uin, format: 'json', ct: 24, cv: 0 };
  if (musicKey) comm.authst = musicKey;
  const probes = [
    {
      source: 'qq-vip-query-v2-list',
      responseKey: 'req_1',
      uin: String(uin),
      body: {
        comm,
        req_1: {
          module: 'userInfo.VipQueryServer',
          method: 'SRFVipQuery_V2',
          param: { uin_list: [String(uin)] },
        },
      },
    },
    {
      source: 'qq-vip-query-v1-list',
      responseKey: 'req_1',
      uin: String(uin),
      body: {
        comm,
        req_1: {
          module: 'userInfo.VipQueryServer',
          method: 'SRFVipQuery',
          param: { uin_list: [String(uin)] },
        },
      },
    },
    {
      source: 'qq-vip-query-v2-single',
      responseKey: 'vip',
      uin: String(uin),
      body: {
        comm,
        vip: {
          module: 'userInfo.VipQueryServer',
          method: 'SRFVipQuery_V2',
          param: { uin: String(uin), uin_list: [String(uin)] },
        },
      },
    },
  ];
  const value = await resolveQQVipFromProbes(probes, async probe => {
    return qqMusicRequest(probe.body, { cookie: true, timeoutMs: 4200 });
  });
  const now = Date.now();
  const stableValue = preserveQQVipStalePositive(cached, value, { now });
  if (stableValue && stableValue.membershipStale) {
    return stableValue;
  }
  if (value && value.resolved) {
    const ttlMs = qqVipCacheTtlMs(value, {
      positiveTtlMs: QQ_VIP_INFO_CACHE_TTL_MS,
      negativeTtlMs: 30 * 1000,
    });
    if (cacheKey && ttlMs > 0) {
      qqVipInfoCache.set(cacheKey, {
        expiresAt: now + ttlMs,
        staleUntil: value.isVip
          ? Math.min(
            now + ttlMs + 10 * 60 * 1000,
            Number(value.expiresAt) > 0 ? Number(value.expiresAt) : Number.MAX_SAFE_INTEGER
          )
          : 0,
        value,
      });
    }
    return value;
  }
  if (opts.force && value && value.errorCount) {
    console.warn('[QQLogin] VIP probe incomplete:', value.errorCount + '/' + probes.length);
  }
  return null;
}

function normalizeQQProfile(body, cookieObj) {
  cookieObj = cookieObj || qqCookieObject();
  const uin = qqCookieUin(cookieObj);
  const data = (body && (body.data || body.profile || body.creator || body.result)) || {};
  const creator = (data.creator || data.user || data.profile || data) || {};
  const vipInfo = data.vipInfo || data.vipinfo || data.vip || creator.vipInfo || creator.vipinfo || {};
  const profileNick = decodeQQCookieValue(creator.nick || creator.nickname || creator.name || creator.hostname || creator.title || '');
  const profileAvatar = creator.headpic || creator.avatar || creator.avatarUrl || creator.logo || '';
  const cookieNick = qqCookieNickname(cookieObj, uin);
  const nick = profileNick || cookieNick || '';
  const avatar = profileAvatar || qqCookieAvatar(cookieObj, uin);
  // Cookie labels may survive a membership downgrade, so only current
  // official profile fields are allowed to become profile membership proof.
  const profileVip = normalizeQQVipPayload({ data, creator, vipInfo }, {});
  return {
    provider: 'qq',
    loggedIn: !!(uin && qqCookieMusicKey(cookieObj)),
    preview: false,
    userId: uin,
    nickname: nick || (uin ? ('QQ ' + uin) : 'QQ 音乐'),
    avatar,
    vipType: profileVip.vipType || 0,
    svipType: profileVip.svipType || 0,
    vipLevel: profileVip.vipLevel || 'none',
    isVip: !!profileVip.isVip,
    isSvip: !!profileVip.isSvip,
    vipLabel: profileVip.vipLabel || '无VIP',
    membershipKnown: !!profileVip.membershipKnown,
    expiresAt: Number(profileVip.expiresAt) || 0,
    hasCookie: !!qqCookie,
    playbackKeyReady: !!qqCookiePlaybackKey(cookieObj),
    profileSource: profileNick || profileAvatar ? 'qq-profile' : (cookieNick || avatar ? 'cookie' : 'fallback'),
    vipSource: profileVip.resolved ? 'qq-profile-vip' : 'profile',
  };
}

async function getQQLoginInfo(options) {
  options = options || {};
  if (options.forceCookie) refreshQQConfiguredCookieStore(true);
  const cookieObj = qqCookieObject();
  const uin = qqCookieUin(cookieObj);
  const musicKey = qqCookieMusicKey(cookieObj);
  if (!uin || !musicKey) return { provider: 'qq', loggedIn: false, hasCookie: !!qqCookie };
  const fallback = normalizeQQProfile(null, cookieObj);
  const vipProbePromise = fetchQQVipStatus(cookieObj, { force: !!options.forceVip }).catch(e => {
    if (options.forceVip) console.warn('[QQLogin] VIP probe skipped:', e.message);
    return null;
  });
  try {
    const u = new URL('https://c.y.qq.com/rsc/fcgi-bin/fcg_get_profile_homepage.fcg');
    u.searchParams.set('cid', '205360838');
    u.searchParams.set('userid', uin);
    u.searchParams.set('reqfrom', '1');
    u.searchParams.set('g_tk', '5381');
    u.searchParams.set('loginUin', uin);
    u.searchParams.set('hostUin', '0');
    u.searchParams.set('format', 'json');
    u.searchParams.set('inCharset', 'utf8');
    u.searchParams.set('outCharset', 'utf-8');
    u.searchParams.set('notice', '0');
    u.searchParams.set('platform', 'yqq.json');
    u.searchParams.set('needNewCode', '0');
    const text = await requestText(u.toString(), {
      headers: { ...QQ_HEADERS, Cookie: qqCookie },
      timeoutMs: options.forceVip ? 6500 : 10000,
    });
    const body = parseJSONText(text);
    const info = normalizeQQProfile(body, cookieObj);
    const vipProbe = await vipProbePromise;
    if (body && (body.code === 1000 || body.result === 301)) {
      return mergeQQVipStatus({ ...fallback, profileUnavailable: true }, vipProbe, vipProbe && vipProbe.vipSource);
    }
    return mergeQQVipStatus(info, vipProbe, vipProbe && vipProbe.vipSource);
  } catch (e) {
    console.warn('[QQLogin] profile check failed:', e.message);
    const vipProbe = await vipProbePromise;
    return mergeQQVipStatus({ ...fallback, profileUnavailable: true }, vipProbe, vipProbe && vipProbe.vipSource);
  }
}

async function qqGetJSON(targetUrl, params, opts) {
  opts = opts || {};
  const u = new URL(targetUrl);
  Object.keys(params || {}).forEach(k => {
    if (params[k] != null) u.searchParams.set(k, String(params[k]));
  });
  const headers = { ...QQ_HEADERS, ...(opts.headers || {}) };
  if (opts.cookie !== false && qqCookie) headers.Cookie = qqCookie;
  const text = await requestText(u.toString(), { headers });
  return parseJSONText(text);
}

function audioProxyHeadersFor(audioUrl, range) {
  const headers = { 'User-Agent': UA, Referer: 'https://music.163.com/' };
  try {
    const host = new URL(audioUrl).hostname.toLowerCase();
    if (host.includes('qq.com') || host.includes('qpic.cn')) headers.Referer = 'https://y.qq.com/';
    if (host.includes('qishui.com') || host.includes('byteimg.com') || host.includes('douyin')) headers.Referer = 'https://www.qishui.com/';
    const kugouReferer = kugouAudioReferer(audioUrl);
    if (kugouReferer) headers.Referer = kugouReferer;
  } catch (e) {}
  if (range) headers.Range = range;
  return headers;
}

function qishuiAudioAuthFromUrl(audioUrl) {
  const text = String(audioUrl || '');
  const idx = text.indexOf('#auth=');
  if (idx < 0) return { cleanUrl: text, auth: '' };
  const authRaw = text.slice(idx + 6);
  let auth = authRaw;
  try { auth = decodeURIComponent(authRaw); } catch (_) {}
  return { cleanUrl: text.slice(0, idx), auth };
}

function qishuiAudioCacheKey(cleanUrl, auth) {
  return crypto.createHash('sha1').update(String(cleanUrl || '') + '\n' + String(auth || '')).digest('hex');
}

function rememberQishuiDecryptedAudio(key, payload) {
  if (!payload || !Buffer.isBuffer(payload.buffer)) return;
  qishuiAudioDecryptCache.set(key, Object.assign({ at: Date.now() }, payload));
  qishuiAudioDecryptCacheBytes += payload.buffer.length;
  while (qishuiAudioDecryptCacheBytes > QISHUI_AUDIO_DECRYPT_CACHE_MAX_BYTES && qishuiAudioDecryptCache.size > 1) {
    const oldest = [...qishuiAudioDecryptCache.entries()].sort((a, b) => (a[1].at || 0) - (b[1].at || 0))[0];
    if (!oldest) break;
    qishuiAudioDecryptCache.delete(oldest[0]);
    qishuiAudioDecryptCacheBytes -= oldest[1].buffer.length;
  }
}

async function getQishuiDecryptedAudio(audioUrl) {
  const parsed = qishuiAudioAuthFromUrl(audioUrl);
  if (!parsed.auth) return null;
  const key = qishuiAudioCacheKey(parsed.cleanUrl, parsed.auth);
  const cached = qishuiAudioDecryptCache.get(key);
  if (cached) {
    cached.at = Date.now();
    return cached;
  }
  const up = await fetch(parsed.cleanUrl, { headers: audioProxyHeadersFor(parsed.cleanUrl, '') });
  if (!up.ok) throw new Error('Qishui encrypted audio fetch failed: HTTP ' + up.status);
  const encryptedBuffer = Buffer.from(await up.arrayBuffer());
  const result = qishuiAudioDecryptor.decrypt({ encryptedBuffer, spadeA: parsed.auth });
  const payload = {
    buffer: result.buffer,
    contentType: result.extension === '.flac' ? 'audio/flac' : 'audio/mp4',
    extension: result.extension,
  };
  rememberQishuiDecryptedAudio(key, payload);
  return payload;
}

function sendAudioBuffer(res, buffer, contentType, range) {
  const total = buffer.length;
  const match = /^bytes=(\d*)-(\d*)$/i.exec(String(range || ''));
  if (match) {
    let start = match[1] ? Number(match[1]) : 0;
    let end = match[2] ? Number(match[2]) : total - 1;
    if (!Number.isFinite(start) || start < 0) start = 0;
    if (!Number.isFinite(end) || end >= total) end = total - 1;
    if (start > end || start >= total) {
      res.writeHead(416, { 'Content-Range': 'bytes */' + total });
      res.end();
      return;
    }
    res.writeHead(206, {
      'Content-Type': contentType || 'audio/mp4',
      'Access-Control-Allow-Origin': '*',
      'Accept-Ranges': 'bytes',
      'Content-Length': end - start + 1,
      'Content-Range': 'bytes ' + start + '-' + end + '/' + total,
    });
    res.end(buffer.subarray(start, end + 1));
    return;
  }
  res.writeHead(200, {
    'Content-Type': contentType || 'audio/mp4',
    'Access-Control-Allow-Origin': '*',
    'Accept-Ranges': 'bytes',
    'Content-Length': total,
  });
  res.end(buffer);
}

function audioContentTypeForUrl(audioUrl, upstreamType) {
  let pathname = '';
  try { pathname = new URL(audioUrl).pathname.toLowerCase(); } catch (e) {}
  if (/\.flac$/.test(pathname)) return 'audio/flac';
  if (/\.mp3$/.test(pathname)) return 'audio/mpeg';
  if (/\.(m4a|mp4)$/.test(pathname)) return 'audio/mp4';
  if (/\.ogg$/.test(pathname)) return 'audio/ogg';
  if (/\.wav$/.test(pathname)) return 'audio/wav';
  return upstreamType || 'audio/mpeg';
}

function mapQQPlaylist(pl, kind) {
  pl = pl || {};
  const dirid = pl.dirid || pl.dir_id || '';
  const liked = Number(dirid || 0) === QQ_LIKED_DIRID || isQQFavoritePlaylist(pl);
  const id = liked ? QQ_LIKED_PLAYLIST_ID : (pl.dissid || pl.tid || dirid || pl.id || pl.diss_id);
  const rawName = pl.diss_name || pl.name || pl.title || '';
  return {
    provider: 'qq',
    source: 'qq',
    id: id ? String(id) : '',
    dirid: dirid ? String(dirid) : '',
    virtual: liked,
    name: liked ? QQ_LIKED_PLAYLIST_NAME : (decodeQQCookieValue(rawName) || rawName),
    cover: liked ? QQ_LIKED_PLAYLIST_COVER : (pl.diss_cover || pl.logo || pl.picurl || pl.cover || ''),
    trackCount: pl.song_cnt || pl.songnum || pl.total_song_num || pl.song_count || 0,
    playCount: pl.listen_num || pl.visitnum || pl.play_count || 0,
    creator: pl.hostname || pl.nick || pl.creator || 'QQ 音乐',
    subscribed: kind === 'collect',
    specialType: liked ? 5 : 0,
    requiresPlaybackKey: false,
  };
}

function mapQQPlaylistTrack(raw) {
  raw = raw || {};
  const track = raw.songid || raw.songmid || raw.mid || raw.name ? raw : (raw.track_info || raw.songInfo || raw.songinfo || raw.song || {});
  const album = track.album || {};
  const artists = mapQQArtists(track.singer || track.singers || []);
  const mid = track.mid || track.songmid || raw.mid || raw.songmid || '';
  const albumMid = album.mid || track.albummid || raw.albummid || '';
  return {
    provider: 'qq',
    source: 'qq',
    type: 'qq',
    id: mid || String(track.id || track.songid || raw.id || raw.songid || ''),
    qqId: track.id || track.songid || raw.id || raw.songid || '',
    mid,
    songmid: mid,
    mediaMid: (track.file && track.file.media_mid) || track.strMediaMid || track.media_mid || raw.strMediaMid || '',
    name: track.name || track.songname || raw.songname || '',
    artist: artists.map(a => a.name).join(' / ') || track.singername || raw.singername || '',
    artists,
    artistId: artists[0] && (artists[0].id || artists[0].mid),
    artistMid: artists[0] && artists[0].mid,
    album: album.name || album.title || track.albumname || raw.albumname || '',
    albumMid,
    cover: qqAlbumCover(albumMid, 300),
    duration: (Number(track.interval || raw.interval) || 0) * 1000,
    fee: track.pay && Number(track.pay.pay_play) ? 1 : 0,
    playable: false,
  };
}

const QQ_PLAYLIST_SYNC_PAGE_SIZE = 200;
const QQ_PLAYLIST_SYNC_MAX_PAGES = 25;

async function fetchQQCreatedPlaylists(uin) {
  const out = [];
  for (let page = 0; page < QQ_PLAYLIST_SYNC_MAX_PAGES; page += 1) {
    const sin = page * QQ_PLAYLIST_SYNC_PAGE_SIZE;
    const body = await qqGetJSON('https://c.y.qq.com/rsc/fcgi-bin/fcg_user_created_diss', {
      hostUin: 0,
      hostuin: uin,
      sin,
      size: QQ_PLAYLIST_SYNC_PAGE_SIZE,
      g_tk: 5381,
      loginUin: uin,
      format: 'json',
      inCharset: 'utf8',
      outCharset: 'utf-8',
      notice: 0,
      platform: 'yqq.json',
      needNewCode: 0,
    }, { headers: { Referer: 'https://y.qq.com/portal/profile.html' } });
    const rows = body && body.data && Array.isArray(body.data.disslist) ? body.data.disslist : [];
    out.push.apply(out, rows);
    if (rows.length < QQ_PLAYLIST_SYNC_PAGE_SIZE) break;
  }
  return out;
}

async function fetchQQCollectedPlaylists(uin) {
  const out = [];
  for (let page = 0; page < QQ_PLAYLIST_SYNC_MAX_PAGES; page += 1) {
    const sin = page * QQ_PLAYLIST_SYNC_PAGE_SIZE;
    const body = await qqGetJSON('https://c.y.qq.com/fav/fcgi-bin/fcg_get_profile_order_asset.fcg', {
      ct: 20,
      cid: 205360956,
      userid: uin,
      reqtype: 3,
      sin,
      ein: sin + QQ_PLAYLIST_SYNC_PAGE_SIZE - 1,
    }, { headers: { Referer: 'https://y.qq.com/portal/profile.html' } });
    const rows = body && body.data && Array.isArray(body.data.cdlist) ? body.data.cdlist : [];
    out.push.apply(out, rows);
    if (rows.length < QQ_PLAYLIST_SYNC_PAGE_SIZE) break;
  }
  return out;
}

async function fetchQQLikedPlaylistPage(opts) {
  opts = opts || {};
  const limit = Math.max(1, Math.min(100, parseInt(opts.limit || '48', 10) || 48));
  const offset = Math.max(0, parseInt(opts.offset || '0', 10) || 0);
  const body = await qqMusicRequest({
    comm: { ct: 24, cv: 0 },
    req_0: {
      module: 'music.srfDissInfo.DissInfo',
      method: 'CgiGetDiss',
      param: {
        disstid: 0,
        dirid: QQ_LIKED_DIRID,
        tag: 1,
        song_begin: offset,
        song_num: limit,
        userinfo: 1,
        orderlist: 1,
      },
    },
  }, { cookie: true, timeoutMs: 10000 });
  const block = body && body.req_0;
  const data = block && block.data || {};
  const code = Number(body && body.code) || Number(block && block.code) || Number(data.code) || Number(data.subcode) || 0;
  if (!block || code !== 0) {
    const err = new Error('QQ_LIKED_SYNC_FAILED_' + code);
    err.code = [1000, 10004, 104003, 301, -100008].includes(code)
      ? 'QQ_LIKED_REQUIRES_PLAYBACK_LOGIN'
      : 'QQ_LIKED_SYNC_FAILED';
    err.qqCode = code;
    throw err;
  }
  const rawTracks = Array.isArray(data.songlist) ? data.songlist : [];
  const tracks = rawTracks.map(mapQQPlaylistTrack).filter(song => song.name && (song.mid || song.id));
  const pageSpan = Math.max(Number(data.songlist_size) || 0, rawTracks.length);
  const upstreamTotal = Math.max(0, Number(data.total_song_num) || 0);
  const total = upstreamTotal || offset + pageSpan;
  const nextOffset = offset + pageSpan;
  return {
    tracks,
    total,
    offset,
    limit,
    pageSpan,
    nextOffset,
    hasMore: !!Number(data.hasmore) || nextOffset < total,
    dirinfo: data.dirinfo || {},
  };
}

function buildQQLikedPlaylistCard(info, likedPage, warning) {
  const tracks = likedPage && likedPage.tracks || [];
  const firstTrack = tracks[0] || null;
  const pageOffset = Math.max(0, Number(likedPage && likedPage.offset) || 0);
  if (likedPage && pageOffset === 0) rememberQQLikedPlaylistCover(info, firstTrack && firstTrack.cover);
  const stableCover = getCachedQQLikedPlaylistCover(info);
  const count = Number(likedPage && likedPage.total) || tracks.length || 0;
  return {
    provider: 'qq',
    source: 'qq',
    id: QQ_LIKED_PLAYLIST_ID,
    dirid: String(QQ_LIKED_DIRID),
    virtual: true,
    name: QQ_LIKED_PLAYLIST_NAME,
    cover: stableCover || (pageOffset === 0 && firstTrack && firstTrack.cover) || QQ_LIKED_PLAYLIST_COVER,
    trackCount: count,
    playCount: 0,
    creator: info && (info.nickname || info.userId) || 'QQ 音乐',
    subscribed: false,
    specialType: 5,
    requiresPlaybackKey: warning === 'QQ_LIKED_REQUIRES_PLAYBACK_LOGIN',
    warning: warning || '',
  };
}

async function getQQLikedPlaylistCard(info) {
  if (!info || !info.playbackKeyReady) {
    return buildQQLikedPlaylistCard(info, null, 'QQ_LIKED_REQUIRES_PLAYBACK_LOGIN');
  }
  try {
    const likedPage = await fetchQQLikedPlaylistPage({ limit: 1, offset: 0 });
    return buildQQLikedPlaylistCard(info, likedPage, '');
  } catch (err) {
    return buildQQLikedPlaylistCard(info, null, err.code || err.message || 'QQ_LIKED_UNAVAILABLE');
  }
}

async function handleQQLikedPlaylistTracks(info, opts) {
  const pageLimit = Math.max(0, Math.min(500, parseInt(opts && opts.limit || '0', 10) || 0));
  const pageOffset = Math.max(0, parseInt(opts && opts.offset || '0', 10) || 0);
  if (!info || !info.playbackKeyReady) {
    return {
      loggedIn: true,
      provider: 'qq',
      playlist: buildQQLikedPlaylistCard(info, null, 'QQ_LIKED_REQUIRES_PLAYBACK_LOGIN'),
      tracks: [],
      error: 'QQ_LIKED_REQUIRES_PLAYBACK_LOGIN',
      message: QQ_LIKED_AUTH_MESSAGE,
      requiresPlaybackKey: true,
    };
  }
  let likedPage = null;
  const coverWarmup = pageOffset > 0 && !getCachedQQLikedPlaylistCover(info)
    ? getQQLikedPlaylistCard(info)
    : null;
  try {
    likedPage = await fetchQQLikedPlaylistPage({ limit: pageLimit || 48, offset: pageOffset });
    if (coverWarmup) await coverWarmup;
  } catch (err) {
    const requiresPlaybackKey = err && err.code === 'QQ_LIKED_REQUIRES_PLAYBACK_LOGIN';
    return {
      loggedIn: true,
      provider: 'qq',
      playlist: buildQQLikedPlaylistCard(info, null, err.code || err.message || 'QQ_LIKED_UNAVAILABLE'),
      tracks: [],
      error: err.code || err.message || 'QQ_LIKED_UNAVAILABLE',
      message: requiresPlaybackKey ? QQ_LIKED_AUTH_MESSAGE : 'QQ 音乐“我的喜欢”同步失败，请稍后刷新重试。',
      requiresPlaybackKey,
    };
  }
  return {
    loggedIn: true,
    provider: 'qq',
    playlist: buildQQLikedPlaylistCard(info, likedPage, ''),
    tracks: likedPage.tracks,
    total: likedPage.total,
    offset: pageOffset,
    limit: likedPage.limit,
    nextOffset: likedPage.nextOffset,
    hasMore: likedPage.hasMore,
    partial: !!pageLimit,
  };
}

async function handleQQUserPlaylists() {
  const info = await getQQLoginInfo();
  if (!info.loggedIn || !info.userId) return { loggedIn: false, provider: 'qq', playlists: [] };
  const uin = info.userId;
  const createdReq = fetchQQCreatedPlaylists(uin);
  const collectReq = fetchQQCollectedPlaylists(uin);
  const likedReq = getQQLikedPlaylistCard(info);
  const [createdRaw, collectRaw, likedRaw] = await Promise.allSettled([createdReq, collectReq, likedReq]);
  const created = createdRaw.status === 'fulfilled' && Array.isArray(createdRaw.value)
    ? createdRaw.value.map(pl => mapQQPlaylist(pl, 'created')) : [];
  const collected = collectRaw.status === 'fulfilled' && Array.isArray(collectRaw.value)
    ? collectRaw.value.map(pl => mapQQPlaylist(pl, 'collect')) : [];
  const likedCard = likedRaw.status === 'fulfilled' ? likedRaw.value : buildQQLikedPlaylistCard(info, null, 'QQ_LIKED_UNAVAILABLE');
  const seen = new Set();
  const base = created.concat(collected).filter(pl => !isQQFavoritePlaylist(pl));
  base.unshift(likedCard);
  const playlists = base.filter(pl => {
    if (!pl.id || !pl.name || seen.has(pl.id)) return false;
    if (isQzoneBackgroundPlaylist(pl)) return false;
    seen.add(pl.id);
    return true;
  }).sort((a, b) => Number(isQQFavoritePlaylist(b)) - Number(isQQFavoritePlaylist(a)));
  return { loggedIn: true, provider: 'qq', userId: uin, playlists };
}

async function handleQQPlaylistTracks(id, opts) {
  opts = opts || {};
  const info = await getQQLoginInfo();
  if (!info.loggedIn || !info.userId) return { loggedIn: false, provider: 'qq', tracks: [] };
  const pid = String(id || '').trim();
  if (!pid) return { loggedIn: true, provider: 'qq', error: 'Missing QQ playlist id', tracks: [] };
  if (isQQLikedPlaylistId(pid)) return handleQQLikedPlaylistTracks(info, opts);
  const pageLimit = Math.max(0, Math.min(500, parseInt(opts.limit || '0', 10) || 0));
  const pageOffset = Math.max(0, parseInt(opts.offset || '0', 10) || 0);
  const result = await qqGetJSON('https://c.y.qq.com/qzone/fcg-bin/fcg_ucc_getcdinfo_byids_cp.fcg', {
    type: 1,
    utf8: 1,
    disstid: pid,
    song_begin: pageOffset,
    song_num: pageLimit || undefined,
    loginUin: info.userId,
    format: 'json',
    inCharset: 'utf8',
    outCharset: 'utf-8',
    notice: 0,
    platform: 'yqq.json',
    needNewCode: 0,
  }, { headers: { Referer: 'https://y.qq.com/n/yqq/playlist' } });
  const detail = result && result.cdlist && result.cdlist[0] ? result.cdlist[0] : {};
  let rawTracks = Array.isArray(detail.songlist) ? detail.songlist : [];
  const totalHint = Number(detail.total_song_num || detail.songnum || detail.song_cnt || detail.song_count || 0) || 0;
  if (pageLimit && rawTracks.length > pageLimit) {
    rawTracks = totalHint && rawTracks.length < totalHint
      ? rawTracks.slice(0, pageLimit)
      : rawTracks.slice(pageOffset, pageOffset + pageLimit);
  }
  const tracks = rawTracks.map(mapQQPlaylistTrack).filter(s => s.name && (s.mid || s.id));
  const total = totalHint || tracks.length;
  const playlist = {
    provider: 'qq',
    id: pid,
    name: detail.dissname || detail.diss_name || detail.name || '',
    cover: detail.logo || detail.diss_cover || '',
    trackCount: total,
  };
  return {
    loggedIn: true,
    provider: 'qq',
    playlist,
    tracks,
    offset: pageOffset,
    limit: pageLimit || tracks.length,
    nextOffset: pageOffset + tracks.length,
    hasMore: pageLimit ? (pageOffset + tracks.length < total || tracks.length >= pageLimit) : false,
    partial: !!pageLimit,
    total,
  };
}

function qqAlbumCover(albumMid, size) {
  if (!albumMid) return '';
  const px = size || 300;
  return 'https://y.qq.com/music/photo_new/T002R' + px + 'x' + px + 'M000' + albumMid + '.jpg?max_age=2592000';
}

function qqSingerAvatar(singerMid, size) {
  if (!singerMid) return '';
  const px = size || 300;
  return 'https://y.qq.com/music/photo_new/T001R' + px + 'x' + px + 'M000' + singerMid + '.jpg?max_age=2592000';
}

function mapQQArtists(raw) {
  return (raw || [])
    .map(a => ({
      id: a && a.id,
      mid: a && a.mid,
      name: (a && (a.name || a.title)) || '',
    }))
    .filter(a => a.name);
}

function mapQQSmartSong(item) {
  item = item || {};
  const mid = item.mid || item.songmid || item.id || '';
  return {
    provider: 'qq',
    source: 'qq',
    type: 'qq',
    id: mid,
    qqId: item.id || item.docid || '',
    mid,
    songmid: mid,
    name: item.name || item.title || '',
    artist: item.singer || '',
    artists: item.singer ? [{ name: item.singer }] : [],
    album: '',
    cover: '',
    duration: 0,
    fee: 0,
    playable: false,
  };
}

function mapQQTrack(track, fallback) {
  track = track || {};
  fallback = fallback || {};
  const album = track.album || {};
  const artists = mapQQArtists(track.singer || []);
  const mid = track.mid || fallback.mid || fallback.songmid || '';
  const albumMid = album.mid || album.pmid || '';
  return {
    provider: 'qq',
    source: 'qq',
    type: 'qq',
    id: mid,
    qqId: track.id || fallback.qqId || fallback.id || '',
    mid,
    songmid: mid,
    mediaMid: track.file && track.file.media_mid,
    name: track.name || track.title || fallback.name || '',
    artist: artists.map(a => a.name).join(' / ') || fallback.artist || '',
    artists: artists.length ? artists : (fallback.artists || []),
    artistId: artists[0] && (artists[0].id || artists[0].mid),
    artistMid: artists[0] && artists[0].mid,
    album: album.name || album.title || fallback.album || '',
    albumMid,
    cover: qqAlbumCover(albumMid, 300) || fallback.cover || '',
    duration: (Number(track.interval) || 0) * 1000,
    fee: track.pay && Number(track.pay.pay_play) ? 1 : 0,
    playable: false,
  };
}

async function qqSmartboxSearch(keywords, limit) {
  const u = new URL(QQ_SMARTBOX_URL);
  u.searchParams.set('format', 'json');
  u.searchParams.set('key', keywords);
  u.searchParams.set('g_tk', '5381');
  u.searchParams.set('loginUin', '0');
  u.searchParams.set('hostUin', '0');
  u.searchParams.set('inCharset', 'utf8');
  u.searchParams.set('outCharset', 'utf-8');
  u.searchParams.set('notice', '0');
  u.searchParams.set('platform', 'yqq.json');
  u.searchParams.set('needNewCode', '0');
  const text = await requestText(u.toString(), { headers: QQ_HEADERS });
  const json = parseJSONText(text);
  const items = json && json.data && json.data.song && json.data.song.itemlist;
  return (Array.isArray(items) ? items : []).slice(0, Math.max(1, Math.min(limit || 6, 10))).map(mapQQSmartSong);
}

function qqSearchSign(text) {
  const hash = crypto.createHash('sha1').update(text).digest('hex');
  const part1 = [23, 14, 6, 36, 16, 40, 7, 19].map(index => hash[index]).join('');
  const part2 = [16, 1, 32, 12, 19, 27, 8, 5].map(index => hash[index]).join('');
  const scramble = [89, 39, 179, 150, 218, 82, 58, 252, 177, 52, 186, 123, 120, 64, 242, 133, 143, 161, 121, 179];
  const bytes = scramble.map((value, index) => value ^ parseInt(hash.slice(index * 2, index * 2 + 2), 16));
  const middle = Buffer.from(bytes).toString('base64').replace(/[\\/+=]/g, '');
  return `zzc${part1}${middle}${part2}`.toLowerCase();
}

async function qqFullSongSearch(keywords, limit, offset) {
  limit = Math.max(1, Math.min(30, Number(limit) || 12));
  offset = Math.max(0, Number(offset) || 0);
  const pageNumber = Math.floor(offset / limit) + 1;
  const payload = {
    comm: {
      ct: '11', cv: '14090508', v: '14090508', tmeAppID: 'qqmusic',
      phonetype: 'EBG-AN10', os_ver: '12', OpenUDID: '0', QIMEI36: '0',
      udid: '0', chid: '0', aid: '0', oaid: '0', taid: '0', tid: '0',
      wid: '0', uid: '0', sid: '0', modeSwitch: '6', teenMode: '0',
      ui_mode: '2', nettype: '1020',
    },
    req: {
      module: 'music.search.SearchCgiService',
      method: 'DoSearchForQQMusicMobile',
      param: {
        search_type: 0,
        searchid: String(Date.now()) + String(Math.random()).slice(2, 8),
        query: keywords,
        page_num: pageNumber,
        num_per_page: limit,
        highlight: 0,
        nqc_flag: 0,
        multi_zhida: 0,
        cat: 2,
        grp: 1,
        sin: offset,
        sem: 0,
      },
    },
  };
  const bodyText = JSON.stringify(payload);
  const json = await requestJson(
    'https://u.y.qq.com/cgi-bin/musics.fcg?sign=' + qqSearchSign(bodyText),
    {
      method: 'POST',
      timeoutMs: 10000,
      headers: {
        'User-Agent': 'QQMusic 14090508(android 12)',
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(bodyText),
      },
    },
    bodyText
  );
  const data = json && json.req && json.req.data;
  const body = data && (data.body || data);
  const items = body && (body.item_song || body.song && body.song.list || body.list);
  return (Array.isArray(items) ? items : [])
    .map(item => mapQQTrack(item && (item.track_info || item.songInfo || item.songinfo || item.song) || item, {}))
    .filter(song => song && song.name && (song.mid || song.id));
}

async function qqSongDetail(mid, fallback) {
  if (!mid) return fallback;
  const json = await qqMusicRequest({
    comm: { ct: 24, cv: 0 },
    songinfo: {
      module: 'music.pf_song_detail_svr',
      method: 'get_song_detail_yqq',
      param: { song_mid: mid },
    },
  });
  const data = json && json.songinfo && json.songinfo.data;
  return mapQQTrack(data && data.track_info, fallback);
}

async function handleQQArtistDetail(mid, limit) {
  const singerMid = String(mid || '').trim();
  const num = Math.max(10, Math.min(80, parseInt(limit || '36', 10) || 36));
  if (!singerMid) return { provider: 'qq', error: 'MISSING_SINGER_MID', artist: null, songs: [] };
  const json = await qqMusicRequest({
    comm: { ct: 24, cv: 0 },
    singer: {
      module: 'music.web_singer_info_svr',
      method: 'get_singer_detail_info',
      param: { sort: 5, singermid: singerMid, sin: 0, num },
    },
  }, { cookie: true });
  const block = json && json.singer;
  if (!block || Number(block.code || 0) !== 0) {
    return { provider: 'qq', error: block && (block.message || block.msg || block.code) || 'QQ_ARTIST_DETAIL_FAILED', artist: null, songs: [] };
  }
  const data = block.data || {};
  const info = data.singer_info || data.singerInfo || {};
  const rawSongs = Array.isArray(data.songlist) ? data.songlist : [];
  const songs = rawSongs
    .map(raw => mapQQTrack(raw && (raw.track_info || raw.songInfo || raw.songinfo || raw.song) || raw, {}))
    .filter(song => song && song.name && (song.mid || song.id));
  const matchedSongArtist = songs[0] && (songs[0].artists || []).find(a => a && a.mid === singerMid);
  const artistMid = info.mid || singerMid;
  const artistName = info.name || info.title || (matchedSongArtist && matchedSongArtist.name) || '';
  const totalSong = Number(data.total_song || data.song_count || 0) || songs.length;
  return {
    provider: 'qq',
    artist: {
      provider: 'qq',
      id: info.id || '',
      mid: artistMid,
      name: artistName,
      avatar: info.pic || info.avatar || qqSingerAvatar(artistMid, 300),
      fans: Number(info.fans || 0) || 0,
      musicSize: totalSong,
      albumSize: Number(data.total_album || 0) || 0,
      mvSize: Number(data.total_mv || 0) || 0,
      // 简介在 singer_brief（**不在** singer_info 里，实测 The Score 648 字）。
      // 部分艺人确实没有，那就如实返回空串，由界面整块隐藏。
      introduction: typeof data.singer_brief === 'string' ? data.singer_brief : '',
    },
    total: totalSong,
    songs,
  };
}

// QQ 专辑简介（独立的"大字段"接口）。
// 主接口（c.y.qq.com 的 album detail）为了响应速度**不返回**简介；
// 简介在 musicu 的 music.musichallAlbum.AlbumInfoServer / GetAlbumDetail -> basicInfo.desc。
// 实测：自传（五月天）有长文本、Never Going Back 为空 —— 没有就如实留空。
async function fetchQQAlbumDesc(albumMid) {
  const mid = String(albumMid || '').trim();
  if (!mid) return '';
  try {
    const json = await qqMusicRequest({
      comm: { ct: 24, cv: 0 },
      album: {
        module: 'music.musichallAlbum.AlbumInfoServer',
        method: 'GetAlbumDetail',
        param: { albumMid: mid },
      },
    }, { cookie: true });
    const blk = json && json.album;
    if (!blk || Number(blk.code || 0) !== 0) return '';
    const bi = (blk.data && blk.data.basicInfo) || {};
    return typeof bi.desc === 'string' ? bi.desc : '';
  } catch (_) {
    return '';   // 取不到就不显示，不编造
  }
}

async function handleQQAlbumDetail(mid, limit) {
  const albumMid = String(mid || '').trim();
  const num = Math.max(10, Math.min(120, parseInt(limit || '80', 10) || 80));
  if (!albumMid) return { provider: 'qq', error: 'MISSING_ALBUM_MID', album: null, songs: [] };
  const body = await qqGetJSON('https://c.y.qq.com/v8/fcg-bin/fcg_v8_album_info_cp.fcg', {
    albummid: albumMid,
    g_tk: 5381,
    loginUin: '0',
    hostUin: '0',
    format: 'json',
    inCharset: 'utf8',
    outCharset: 'utf-8',
    notice: 0,
    platform: 'yqq.json',
    needNewCode: 0,
  }, { headers: { Referer: 'https://y.qq.com/n/ryqq/albumDetail/' + encodeURIComponent(albumMid) } });
  const data = body && body.data || {};
  const rawSongs = Array.isArray(data.list) ? data.list : (Array.isArray(data.songlist) ? data.songlist : []);
  const songs = rawSongs
    .slice(0, num)
    .map(raw => {
      const song = mapQQPlaylistTrack(Object.assign({}, raw, {
        albummid: raw.albummid || albumMid,
        albumname: raw.albumname || data.name || data.title || data.albumname || '',
      }));
      if (song && !song.cover) song.cover = qqAlbumCover(albumMid, 300);
      if (song && !song.albumMid) song.albumMid = albumMid;
      return song;
    })
    .filter(song => song && song.name && (song.mid || song.id));
  const singerName = data.singername || data.singerName || data.singer_name || (songs[0] && songs[0].artist) || '';
  return {
    provider: 'qq',
    album: {
      provider: 'qq',
      mid: albumMid,
      albumMid,
      id: data.id || data.albumid || '',
      name: data.name || data.title || data.albumname || '',
      artist: singerName,
      cover: qqAlbumCover(albumMid, 300),
      releaseDate: data.aDate || data.publictime || data.pub_time || '',
      trackCount: Number(data.total_song_num || data.total || data.songnum || rawSongs.length) || songs.length,
    },
    songs,
    total: Number(data.total_song_num || data.total || data.songnum || rawSongs.length) || songs.length,
  };
}

async function handleQQSearch(keywords, limit, offset) {
  const kw = String(keywords || '').trim();
  if (!kw) return [];
  limit = Math.max(1, Math.min(30, Number(limit) || 12));
  offset = Math.max(0, Number(offset) || 0);
  console.log('[QQSearch]', kw, 'limit:', limit, 'offset:', offset);
  let base = [];
  try {
    base = await qqFullSongSearch(kw, limit, offset);
  } catch (err) {
    console.warn('[QQSearch] full search failed:', err.message);
  }
  if (!base.length && offset === 0) base = await qqSmartboxSearch(kw, limit);
  const detailed = await Promise.all(base.map(async item => {
    try { return await qqSongDetail(item.mid, item); }
    catch (e) {
      console.warn('[QQSearch] detail failed:', item.mid, e.message);
      return item;
    }
  }));
  const seen = new Set();
  return detailed.filter(song => {
    const key = song && (song.mid || song.id || (song.name + '|' + song.artist));
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return !!song.name;
  });
}

function truthyQQPlaybackHint(value) {
  const text = String(value == null ? '' : value).trim().toLowerCase();
  return value === true || text === '1' || text === 'true' || text === 'yes' || text === 'vip';
}

function qqPlaybackMemberHints(hints) {
  hints = hints || {};
  const fee = Number(hints.fee || hints.Fee || 0) || 0;
  const privilege = Number(hints.privilege || hints.Privilege || hints.mediaPrivilege || hints.media_privilege || 0) || 0;
  return !!(
    truthyQQPlaybackHint(hints.vipRequired) ||
    truthyQQPlaybackHint(hints.needVip) ||
    truthyQQPlaybackHint(hints.onlyVipPlayable) ||
    truthyQQPlaybackHint(hints.only_vip_playable) ||
    fee > 0 ||
    privilege >= 9
  );
}

// Keep the complete vkey + media verification path below the renderer's
// 15-second QQ request deadline (6.0s + 6.2s, with ~2.8s response margin).
const QQ_VKEY_REQUEST_TIMEOUT_MS = 6000;
const QQ_AUDIO_PROBE_TOTAL_MS = 6200;
const QQ_AUDIO_PROBE_ATTEMPT_MS = 2000;
const AUDIO_URL_PROBE_BYTES = 8192;
function audioProbeMagic(buffer) {
  if (!buffer || !buffer.length) return '';
  if (buffer.length >= 3 && buffer.subarray(0, 3).toString('ascii') === 'ID3') return 'mp3-id3';
  if (buffer.length >= 4 && buffer.subarray(0, 4).toString('ascii') === 'fLaC') return 'flac';
  if (buffer.length >= 4 && buffer.subarray(0, 4).toString('ascii') === 'OggS') return 'ogg';
  if (buffer.length >= 12 && buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString('ascii') === 'WAVE') return 'wave';
  if (buffer.length >= 12 && buffer.subarray(4, 8).toString('ascii') === 'ftyp') return 'mp4';
  const scan = Math.min(buffer.length - 1, 2048);
  for (let i = 0; i < scan; i++) {
    if (buffer[i] === 0xff && (buffer[i + 1] & 0xe0) === 0xe0) return 'mpeg-frame';
  }
  return '';
}
async function probePlaybackAudioUrl(audioUrl, timeoutMs) {
  try {
    const probeStartedAt = Date.now();
    const probeBudgetMs = Math.max(800, Number(timeoutMs) || QQ_AUDIO_PROBE_ATTEMPT_MS);
    const resp = await fetchWithTimeout(audioUrl, {
      headers: audioProxyHeadersFor(audioUrl, 'bytes=0-' + (AUDIO_URL_PROBE_BYTES - 1)),
    }, probeBudgetMs);
    const status = Number(resp.status) || 0;
    const contentType = String(resp.headers.get('content-type') || '').toLowerCase();
    const chunks = [];
    let bytes = 0;
    if (resp.body && (status === 200 || status === 206)) {
      const reader = resp.body.getReader();
      const deadline = probeStartedAt + probeBudgetMs;
      try {
        while (bytes < AUDIO_URL_PROBE_BYTES && Date.now() < deadline) {
          const chunk = await readStreamChunkWithTimeout(reader, Math.max(50, deadline - Date.now()));
          if (chunk.done) break;
          const buf = Buffer.from(chunk.value || []);
          if (!buf.length) continue;
          chunks.push(buf);
          bytes += buf.length;
        }
      } finally {
        try { await reader.cancel(); } catch (_) {}
      }
    } else {
      try { if (resp.body && typeof resp.body.cancel === 'function') await resp.body.cancel(); } catch (_) {}
    }
    const sample = chunks.length ? Buffer.concat(chunks, bytes).subarray(0, AUDIO_URL_PROBE_BYTES) : Buffer.alloc(0);
    const magic = audioProbeMagic(sample);
    const contentLooksText = /text\/html|application\/(json|xml)|text\/plain/.test(contentType);
    return {
      ok: (status === 200 || status === 206) && sample.length >= 512 && !contentLooksText && !!magic,
      status,
      bytes: sample.length,
      contentType,
      magic,
    };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      reason: err && err.name === 'AbortError' ? 'timeout' : 'network',
    };
  }
}
async function probeQQAudioUrl(audioUrl, timeoutMs) {
  return probePlaybackAudioUrl(audioUrl, timeoutMs || QQ_AUDIO_PROBE_ATTEMPT_MS);
}

async function handleQQSongUrl(mid, mediaMid, qualityPreference, playbackHints) {
  const songmid = String(mid || '').trim();
  if (!songmid) return { provider: 'qq', url: '', error: 'MISSING_MID', message: 'Missing QQ song mid' };
  const guid = String(10000000 + Math.floor(Math.random() * 90000000));
  const cookieObj = qqCookieObject();
  const uin = qqCookieUin(cookieObj) || '0';
  const playbackKey = qqCookiePlaybackKey(cookieObj);
  const musicKey = playbackKey;
  const fileMediaMid = String(mediaMid || '').trim();
  const requestedQuality = normalizeQualityPreference(qualityPreference);
  const memberTrackHint = qqPlaybackMemberHints(playbackHints);
  const hasQQPlaybackSession = !!(uin && uin !== '0' && musicKey);
  const mediaIds = [];
  if (fileMediaMid) mediaIds.push(fileMediaMid);
  if (songmid && !mediaIds.includes(songmid)) mediaIds.push(songmid);
  const fileCandidates = mediaIds.flatMap(mediaId =>
    qualityCandidatesFrom(requestedQuality, QQ_QUALITY_CANDIDATE_TEMPLATES)
      .map(item => ({ ...item, mediaId, filename: item.prefix + mediaId + item.ext }))
  );
  const filenames = fileCandidates.map(item => item.filename);
  const param = {
    guid,
    songmid: filenames.length ? filenames.map(() => songmid) : [songmid],
    songtype: filenames.length ? filenames.map(() => 0) : [0],
    uin,
    loginflag: 1,
    platform: '20',
  };
  if (filenames.length) param.filename = filenames;
  const comm = { uin, format: 'json', ct: musicKey ? 19 : 24, cv: 0 };
  if (musicKey) comm.authst = musicKey;
  const json = await qqMusicRequest({
    comm,
    req_0: {
      module: 'vkey.GetVkeyServer',
      method: 'CgiGetVkey',
      param,
    },
  }, { cookie: true, timeoutMs: QQ_VKEY_REQUEST_TIMEOUT_MS });
  const data = json && json.req_0 && json.req_0.data;
  const infos = (data && Array.isArray(data.midurlinfo)) ? data.midurlinfo : [];
  const purlInfos = infos.filter(item => item && item.purl);
  const sips = (data && Array.isArray(data.sip) && data.sip.length ? data.sip : ['https://ws.stream.qqmusic.qq.com/']).filter(Boolean);
  const probeDeadline = Date.now() + QQ_AUDIO_PROBE_TOTAL_MS;
  const probeFailures = [];
  let playableInfo = null;
  let playableUrl = '';
  for (let infoIndex = 0; infoIndex < purlInfos.length && !playableUrl; infoIndex++) {
    const candidateInfo = purlInfos[infoIndex];
    for (let sipIndex = 0; sipIndex < sips.length && !playableUrl; sipIndex++) {
      const remainingMs = probeDeadline - Date.now();
      if (remainingMs < 300) break;
      const candidateUrl = String(sips[sipIndex] || '') + String(candidateInfo.purl || '');
      const probe = await probeQQAudioUrl(candidateUrl, Math.min(QQ_AUDIO_PROBE_ATTEMPT_MS, remainingMs));
      if (probe.ok) {
        playableInfo = candidateInfo;
        playableUrl = candidateUrl;
        break;
      }
      const probeMeta = fileCandidates.find(item => item.filename === candidateInfo.filename) || {};
      probeFailures.push((probeMeta.label || candidateInfo.filename || 'unknown') + ':' + (probe.status || probe.reason || 'failed'));
    }
  }
  const info = playableInfo || purlInfos[0] || infos[0];
  if (playableUrl && playableInfo) {
    const info = playableInfo;
    const fileMeta = fileCandidates.find(item => item.filename === info.filename) || {};
    return {
      provider: 'qq',
      url: playableUrl,
      trial: false,
      playable: true,
      playbackReady: true,
      loggedIn: hasQQPlaybackSession,
      userId: hasQQPlaybackSession ? uin : '',
      playbackKeyReady: !!(uin && playbackKey),
      vipRequired: memberTrackHint,
      level: fileMeta.level || info.filename || '',
      quality: fileMeta.label || info.filename || '',
      filename: info.filename || '',
      probeFailures: probeFailures.slice(0, 12),
      requestedQuality,
    };
  }
  const restriction = classifyQQPlaybackRestriction(info, {
    hasSession: !!(uin && musicKey),
    hasPlaybackKey: !!(uin && playbackKey),
  });
  return {
    provider: 'qq',
    url: '',
    playable: false,
    error: 'QQ_URL_UNAVAILABLE',
    loggedIn: hasQQPlaybackSession,
    playbackKeyReady: !!(uin && playbackKey),
    userId: hasQQPlaybackSession ? uin : '',
    vipRequired: memberTrackHint,
    restriction,
    reason: restriction.category,
    message: restriction.message,
    qqCode: info && (info.result || info.code || info.errtype),
    rawMessage: info && (info.msg || info.tips || info.errmsg || ''),
    tried: fileCandidates.map(item => item.label + ' · ' + item.filename),
    probeFailures: probeFailures.slice(0, 12),
    requestedQuality,
  };
}

function mapQQComment(raw) {
  raw = raw || {};
  const user = raw.user || raw.uin || {};
  const nickname = raw.nick || raw.nickname || raw.encrypt_uin || user.nick || user.nickname || user.name || 'QQ 音乐用户';
  const avatar = raw.avatarurl || raw.avatar || user.avatarurl || user.avatar || '';
  const timeRaw = Number(raw.time || raw.commenttime || raw.createTime || 0) || 0;
  return {
    id: raw.commentid || raw.commentId || raw.id || '',
    content: raw.rootcommentcontent || raw.content || raw.comment || '',
    likedCount: Number(raw.praisenum || raw.praise_num || raw.likedCount || 0) || 0,
    time: timeRaw && timeRaw < 10000000000 ? timeRaw * 1000 : timeRaw,
    user: {
      id: raw.encrypt_uin || raw.uin || user.uin || '',
      nickname,
      avatar,
    },
  };
}

async function handleQQSongComments(id, mid, limit, offset) {
  let topid = String(id || '').replace(/\D/g, '');
  if (!topid && mid) {
    try {
      const detail = await qqSongDetail(mid, { mid });
      topid = String((detail && (detail.qqId || detail.id)) || '').replace(/\D/g, '');
    } catch (e) {
      console.warn('[QQComments] detail fallback failed:', e.message);
    }
  }
  if (!topid) return { provider: 'qq', error: 'Missing QQ song id', comments: [] };
  const page = Math.max(0, Math.floor((offset || 0) / Math.max(1, limit || 20)));
  const uin = qqCookieUin() || '0';
  const body = await qqGetJSON('https://c.y.qq.com/base/fcgi-bin/fcg_global_comment_h5.fcg', {
    g_tk: '5381',
    loginUin: uin,
    hostUin: '0',
    format: 'json',
    inCharset: 'utf8',
    outCharset: 'utf-8',
    notice: '0',
    platform: 'yqq.json',
    needNewCode: '0',
    cid: '205360772',
    reqtype: '2',
    biztype: '1',
    topid,
    cmd: '8',
    needmusiccrit: '0',
    pagenum: String(page),
    pagesize: String(limit || 20),
  }, { headers: { Referer: 'https://y.qq.com/n/ryqq/songDetail/' + encodeURIComponent(mid || topid) } });
  const hotList = body && body.hot_comment && body.hot_comment.commentlist;
  const normalList = body && body.comment && body.comment.commentlist;
  const raw = (offset === 0 && Array.isArray(hotList) && hotList.length) ? hotList : (normalList || []);
  const comments = (raw || []).map(mapQQComment).filter(c => c.content);
  const total = Number(body && body.comment && (body.comment.commenttotal || body.comment.comment_total)) || comments.length;
  return { provider: 'qq', id: topid, total, comments, hot: !!(offset === 0 && Array.isArray(hotList) && hotList.length) };
}

function decodeHtmlEntities(text) {
  return String(text || '')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCharCode(parseInt(dec, 10)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/&nbsp;/g, ' ');
}

function decodeQQLyricText(text) {
  let raw = decodeHtmlEntities(String(text || '').trim());
  if (!raw) return '';
  const compact = raw.replace(/\s+/g, '');
  const looksBase64 = compact.length >= 8 && compact.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(compact);
  if (looksBase64 && !/^\s*\[/.test(raw)) {
    try {
      const decoded = Buffer.from(compact, 'base64').toString('utf8').replace(/^\uFEFF/, '');
      if (decoded && (decoded.includes('[') || /[\u4e00-\u9fa5]/.test(decoded))) raw = decoded;
    } catch (e) {
      console.warn('[QQLyric] base64 decode failed:', e.message);
    }
  }
  return decodeHtmlEntities(raw).replace(/\r\n/g, '\n').trim();
}

function normalizeQQSongId(id) {
  const n = String(id || '').replace(/\D/g, '');
  return n ? Number(n) : 0;
}

async function handleQQLyric(mid, id) {
  const songMID = String(mid || '').trim();
  const songID = normalizeQQSongId(id);
  if (!songMID && !songID) return { provider: 'qq', error: 'Missing QQ song mid or id', lyric: '' };

  let lyricText = '';
  let transText = '';
  let qrcText = '';
  let romaText = '';
  let source = 'qq-musicu';

  try {
    const param = {};
    if (songMID) param.songMID = songMID;
    if (songID) param.songID = songID;
    const json = await qqMusicRequest({
      comm: { ct: 24, cv: 0 },
      lyric: {
        module: 'music.musichallSong.PlayLyricInfo',
        method: 'GetPlayLyricInfo',
        param,
      },
    }, { cookie: true });
    const data = json && json.lyric && json.lyric.data;
    lyricText = decodeQQLyricText(data && data.lyric);
    transText = decodeQQLyricText(data && data.trans);
    qrcText = decodeQQLyricText(data && data.qrc);
    romaText = decodeQQLyricText(data && data.roma);
  } catch (e) {
    console.warn('[QQLyric] musicu failed:', e.message);
  }

  if (!lyricText && songMID) {
    try {
      const body = await qqGetJSON('https://c.y.qq.com/lyric/fcgi-bin/fcg_query_lyric_new.fcg', {
        songmid: songMID,
        songtype: '0',
        format: 'json',
        nobase64: '1',
        g_tk: '5381',
        loginUin: qqCookieUin() || '0',
        hostUin: '0',
        inCharset: 'utf8',
        outCharset: 'utf-8',
        notice: '0',
        platform: 'yqq.json',
        needNewCode: '0',
      }, { headers: { Referer: 'https://y.qq.com/portal/player.html' } });
      lyricText = decodeQQLyricText(body && body.lyric);
      transText = decodeQQLyricText(body && (body.trans || body.tlyric)) || transText;
      source = 'qq-legacy';
    } catch (e) {
      console.warn('[QQLyric] legacy failed:', e.message);
    }
  }

  return {
    provider: 'qq',
    id: songID || '',
    mid: songMID,
    lyric: lyricText,
    tlyric: transText,
    yrc: '',
    qrc: qrcText,
    roma: romaText,
    source: lyricText ? source : 'qq-empty',
  };
}

function mapPodcastRadio(r) {
  r = r || {};
  const dj = r.dj || r.djSimple || r.djUser || r.creator || {};
  const id = r.id || r.rid || r.radioId;
  return {
    id,
    rid: id,
    name: r.name || r.radioName || '',
    cover: r.picUrl || r.picURL || r.coverUrl || r.coverImgUrl || r.avatarUrl || '',
    desc: r.desc || r.description || r.rcmdText || '',
    djName: dj.nickname || r.djName || r.nickname || '',
    category: r.category || r.categoryName || '',
    programCount: r.programCount || r.programNum || r.programCnt || 0,
    subCount: r.subCount || r.subedCount || r.subscriberCount || 0,
  };
}

function mapPodcastProgram(p, fallbackRadio) {
  p = p || {};
  const mainSong = p.mainSong || p.song || p.mainTrack || {};
  const radio = p.radio || fallbackRadio || {};
  const mappedRadio = mapPodcastRadio(radio);
  const artists = mapArtists(mainSong.ar || mainSong.artists || []);
  const album = mainSong.al || mainSong.album || {};
  const dj = p.dj || radio.dj || {};
  const playableId = mainSong.id || p.mainSongId || p.songId;
  return {
    type: 'podcast',
    source: 'podcast',
    id: playableId,
    programId: p.id || p.programId,
    radioId: mappedRadio.id,
    name: p.name || mainSong.name || '',
    artist: mappedRadio.name || dj.nickname || artists.map(a => a.name).join(' / ') || mappedRadio.djName || '',
    artists,
    artistId: artists[0] && artists[0].id,
    album: mappedRadio.name || album.name || 'Podcast',
    cover: p.coverUrl || p.cover || p.blurCoverUrl || mappedRadio.cover || album.picUrl || '',
    duration: p.duration || mainSong.dt || mainSong.duration || 0,
    fee: mainSong.fee,
    djName: mappedRadio.djName || dj.nickname || '',
    radioName: mappedRadio.name || '',
    desc: p.description || p.desc || '',
    createTime: p.createTime || 0,
    serialNum: p.serialNum || p.serial || 0,
  };
}

function firstArrayFrom(obj, keys) {
  obj = obj || {};
  for (const key of keys) {
    const value = obj[key];
    if (Array.isArray(value)) return value;
    if (value && Array.isArray(value.list)) return value.list;
    if (value && Array.isArray(value.data)) return value.data;
    if (value && Array.isArray(value.resources)) return value.resources;
  }
  return [];
}

function mapPodcastVoice(v) {
  v = v || {};
  const raw = v.resource || v.voice || v.data || v.program || v;
  const mainSong = raw.mainSong || raw.song || raw.track || {};
  const radio = raw.radio || raw.djRadio || raw.voiceList || raw.podcast || {};
  const playableId = raw.trackId || raw.songId || raw.mainSongId || mainSong.id || raw.id;
  return {
    type: 'podcast',
    source: 'podcast',
    sourceType: 'podcast-voice',
    id: playableId,
    programId: raw.programId || raw.voiceId || raw.id,
    radioId: radio.id || radio.radioId || radio.voiceListId || raw.radioId || raw.voiceListId,
    name: raw.name || raw.songName || raw.title || mainSong.name || '',
    artist: (radio.name || radio.radioName || radio.voiceListName || raw.podcastName || raw.djName || 'Voice'),
    album: radio.name || radio.radioName || raw.podcastName || 'Podcast',
    cover: raw.coverUrl || raw.cover || raw.picUrl || raw.coverImgUrl || radio.picUrl || radio.coverUrl || '',
    duration: raw.duration || raw.durationMs || mainSong.dt || mainSong.duration || 0,
    djName: raw.djName || (radio.dj && radio.dj.nickname) || '',
    radioName: radio.name || radio.radioName || raw.podcastName || '',
    desc: raw.desc || raw.description || '',
  };
}

function mapPodcastCollectionRadio(r, key) {
  const radio = mapPodcastRadio(r);
  return {
    ...radio,
    type: 'podcast-radio',
    sourceType: 'podcast-radio',
    collectionKey: key || '',
    radioId: radio.id,
    name: radio.name,
    artist: radio.djName || radio.category || 'Podcast',
    album: radio.category || 'Podcast',
  };
}

function podcastCollectionMeta(key, items) {
  const meta = {
    collect: { key: 'collect', title: '收藏播客', sub: '你收藏的播客', itemType: 'radio' },
    created: { key: 'created', title: '创建播客', sub: '你创建的播客', itemType: 'radio' },
    liked: { key: 'liked', title: '喜欢的声音', sub: '收藏或最近喜欢的声音', itemType: 'voice' },
  }[key] || { key, title: key, sub: '', itemType: 'radio' };
  const first = (items || [])[0] || {};
  return {
    ...meta,
    count: (items || []).length,
    cover: first.cover || first.picUrl || first.coverUrl || '',
  };
}

async function fetchMyPodcastItems(key, info, limit, offset) {
  limit = Math.max(8, Math.min(60, Number(limit) || 30));
  offset = Math.max(0, Number(offset) || 0);
  if (key === 'collect') {
    const r = await dj_sublist({ limit, offset, cookie: userCookie, timestamp: Date.now() });
    const raw = firstArrayFrom(r.body, ['djRadios', 'djradios', 'radios', 'data']);
    return { itemType: 'radio', items: raw.map(x => mapPodcastCollectionRadio(x, key)).filter(x => x.id) };
  }
  if (key === 'created') {
    const r = await user_audio({ uid: info.userId, cookie: userCookie, timestamp: Date.now() });
    const raw = firstArrayFrom(r.body, ['data', 'djRadios', 'djradios', 'radios']);
    return { itemType: 'radio', items: raw.map(x => mapPodcastCollectionRadio(x, key)).filter(x => x.id) };
  }
  if (key === 'paid') {
    const r = await dj_paygift({ limit, offset, cookie: userCookie, timestamp: Date.now() });
    const raw = firstArrayFrom(r.body, ['data', 'djRadios', 'djradios', 'radios']);
    return { itemType: 'radio', items: raw.map(x => mapPodcastCollectionRadio(x, key)).filter(x => x.id) };
  }
  if (key === 'liked') {
    let raw = [];
    try {
      const sati = await sati_resource_sub_list({ cookie: userCookie, timestamp: Date.now() });
      raw = firstArrayFrom(sati.body, ['data', 'resources', 'list']);
    } catch (e) {
      console.warn('[MyPodcastLiked] sati sub list failed:', e.message);
    }
    if (!raw.length) {
      try {
        const recent = await record_recent_voice({ limit, cookie: userCookie, timestamp: Date.now() });
        raw = firstArrayFrom(recent.body, ['data', 'list', 'resources']);
      } catch (e) {
        console.warn('[MyPodcastLiked] recent voice fallback failed:', e.message);
      }
    }
    return { itemType: 'voice', items: raw.map(mapPodcastVoice).filter(x => x.id && x.name) };
  }
  return { itemType: 'radio', items: [] };
}

// ---------- 业务: 取歌曲URL (探测试听) ----------
//   返回 { url, trial, level, br }
//   trial=true 表示这是试听片段 (freeTrialInfo 非空)
async function resolveNeteaseDirectSongUrl(id, loginInfo, qualityPreference) {
  console.log('[SongUrl] id:', id, 'logged-in:', !!userCookie);
  const resolveDeadline = Date.now() + NETEASE_DIRECT_RESOLVE_BUDGET_MS;
  const requestedQuality = normalizeQualityPreference(qualityPreference);
  const svipReady = hasNeteaseSvip(loginInfo);
  const qualities = qualityCandidatesFrom(requestedQuality, NETEASE_QUALITY_CANDIDATES)
    .filter(q => !q.svip || svipReady);

  let trialFallback = null; // 兜底: 即使是试听也要能播
  let lastData = null;
  let lastError = null;
  const probeFailures = [];
  const probeCache = new Map();

  for (const q of qualities) {
    if (resolveDeadline - Date.now() < 500) break;
    try {
      // 优先用 v1 接口 (支持更高音质 level 字段)
      let result;
      try {
        result = await promiseWithTimeout(
          song_url_v1({ id, level: q.level, cookie: userCookie }),
          Math.min(2600, Math.max(500, resolveDeadline - Date.now())),
          'NETEASE_DIRECT_URL_TIMEOUT'
        );
      } catch (e) {
        lastError = e;
        if (resolveDeadline - Date.now() < 500) throw e;
        result = await promiseWithTimeout(
          song_url({ id, br: q.br, cookie: userCookie }),
          Math.min(2200, Math.max(500, resolveDeadline - Date.now())),
          'NETEASE_LEGACY_URL_TIMEOUT'
        );
      }
      const d = result.body && result.body.data && result.body.data[0];
      if (d) lastData = d;
      const url = d && d.url;
      const freeTrial = d && d.freeTrialInfo;
      console.log('[SongUrl]', q.level, '->', url ? 'OK' : 'no url', freeTrial ? '(TRIAL)' : '');
      let probe = null;
      if (url) {
        probe = probeCache.get(url);
        if (!probe) {
          probe = await probePlaybackAudioUrl(url, Math.min(2500, Math.max(600, resolveDeadline - Date.now())));
          probeCache.set(url, probe);
        }
        if (!probe.ok || !probe.magic) {
          probeFailures.push(q.level + ':' + (probe.status || probe.reason || 'invalid-audio'));
          continue;
        }
      }
      if (url && !freeTrial && probe && probe.ok) {
        return {
          provider: 'netease',
          source: 'netease',
          url,
          trial: false,
          playable: true,
          level: q.level,
          quality: q.label,
          br: d.br,
          requestedQuality,
          probeStatus: probe.status,
          probeBytes: probe.bytes,
          probeMagic: probe.magic,
        };
      }
      if (url && freeTrial && probe && probe.ok && !trialFallback) {
        trialFallback = {
          provider: 'netease',
          source: 'netease',
          url,
          trial: true,
          playable: true,
          level: q.level,
          quality: q.label,
          br: d.br,
          requestedQuality,
          trialInfo: freeTrial,
          restriction: classifyNeteasePlaybackRestriction(d, loginInfo),
          probeStatus: probe.status,
          probeBytes: probe.bytes,
          probeMagic: probe.magic,
        };
      }
    } catch (err) {
      lastError = err;
      console.log('[SongUrl]', q.level, 'failed:', err.message);
    }
  }
  if (trialFallback) return trialFallback;
  const restriction = classifyNeteasePlaybackRestriction(lastData, loginInfo);
  return {
    provider: 'netease',
    source: 'netease',
    url: null,
    trial: false,
    playable: false,
    reason: restriction.category,
    message: restriction.message,
    restriction,
    lastCode: lastData && lastData.code,
    fee: lastData && lastData.fee,
    error: lastError && lastError.message,
    probeFailures: probeFailures.slice(0, 12),
    requestedQuality,
  };
}

async function resolveNeteaseSameTrackPlayback(id, loginInfo, qualityPreference, matchHints, requestDeadline) {
  const ownDeadline = Date.now() + NETEASE_SOURCE_MATCH_TOTAL_BUDGET_MS;
  const deadline = Number(requestDeadline) > 0 ? Math.min(ownDeadline, Number(requestDeadline)) : ownDeadline;
  let candidates = [];
  try {
    const lookupBudget = Math.min(NETEASE_SOURCE_MATCH_LOOKUP_BUDGET_MS, Math.max(500, deadline - Date.now()));
    candidates = await promiseWithTimeout(
      findNeteaseSameTrackCandidates(id, matchHints, Date.now() + lookupBudget),
      lookupBudget,
      'NETEASE_SOURCE_MATCH_LOOKUP_TIMEOUT'
    );
  } catch (err) {
    console.warn('[NeteaseSourceMatch] lookup failed:', err.code || err.message);
    return null;
  }
  const excludedIds = new Set(String(matchHints && matchHints.excludeIds || '')
    .split(',')
    .map(value => String(value || '').trim())
    .filter(Boolean));
  const attemptedIds = [...excludedIds];
  for (let index = 0; index < candidates.length; index++) {
    const candidate = candidates[index];
    const candidateId = String(candidate && candidate.song && candidate.song.id || '');
    if (!candidateId || excludedIds.has(candidateId)) continue;
    attemptedIds.push(candidateId);
    try {
      const remainingMs = deadline - Date.now();
      if (remainingMs < 800) break;
      const playback = await promiseWithTimeout(
        resolveNeteaseDirectSongUrl(candidate.song.id, loginInfo, qualityPreference),
        Math.min(NETEASE_DIRECT_RESOLVE_BUDGET_MS, remainingMs),
        'NETEASE_SOURCE_MATCH_PLAYBACK_TIMEOUT'
      );
      if (!playback || !playback.url || playback.trial) continue;
      return { candidate, playback, triedIds: attemptedIds.slice() };
    } catch (err) {
      console.warn('[NeteaseSourceMatch] candidate failed:', candidate.song && candidate.song.id, err.code || err.message);
    }
  }
  return null;
}

async function handleSongUrl(id, loginInfo, qualityPreference, matchHints) {
  const hints = matchHints || {};
  const requestDeadline = Date.now() + NETEASE_SONG_URL_TOTAL_BUDGET_MS;
  let direct = null;
  if (!hints.skipDirect) {
    try {
      direct = await promiseWithTimeout(
        resolveNeteaseDirectSongUrl(id, loginInfo, qualityPreference),
        Math.min(NETEASE_DIRECT_RESOLVE_BUDGET_MS + 300, Math.max(500, requestDeadline - Date.now())),
        'NETEASE_DIRECT_RESOLVE_TIMEOUT'
      );
    } catch (err) {
      const restriction = playbackRestriction('netease', 'url_unavailable', '网易云音源请求超时，已继续尝试站内同一录音版本', 'retry', { code: err.code || 'NETEASE_DIRECT_RESOLVE_TIMEOUT' });
      direct = {
        provider: 'netease',
        source: 'netease',
        url: null,
        trial: false,
        playable: false,
        reason: restriction.category,
        message: restriction.message,
        restriction,
        error: err.code || err.message,
      };
    }
  } else {
    const restriction = playbackRestriction('netease', 'url_unavailable', '正在继续尝试网易云站内的其它同曲版本', 'retry', { code: 'NETEASE_DIRECT_SKIPPED_AFTER_MATCH_FAILURE' });
    direct = {
      provider: 'netease',
      source: 'netease',
      url: null,
      trial: false,
      playable: false,
      reason: restriction.category,
      message: restriction.message,
      restriction,
      error: 'NETEASE_DIRECT_SKIPPED_AFTER_MATCH_FAILURE',
    };
  }
  if (direct && direct.url && !direct.trial) return direct;
  const sourceMatchAttempted = !!(String(hints.name || hints.title || '').trim() && String(hints.artist || '').trim());
  const matched = await resolveNeteaseSameTrackPlayback(id, loginInfo, qualityPreference, hints, requestDeadline);
  if (!matched) return { ...direct, sourceMatchAttempted };
  return {
    ...matched.playback,
    provider: 'netease',
    source: 'netease-same-track',
    sourceMatch: true,
    matchKind: matched.candidate.fingerprintMatches > 0
      ? 'netease_same_recording'
      : (matched.candidate.officialRecommendation ? 'netease_official_alternate' : 'netease_same_track_metadata'),
    matchedFromId: String(id || ''),
    requestedSongId: String(id || ''),
    resolvedNeteaseId: String(matched.candidate.song.id || ''),
    resolvedSongId: String(matched.candidate.song.id || ''),
    matchedSong: matched.candidate.song,
    matchScore: Math.round(matched.candidate.score || 0),
    fingerprintMatches: matched.candidate.fingerprintMatches || 0,
    sourceMatchTriedIds: matched.triedIds || [String(matched.candidate.song.id || '')],
    originalRestriction: direct && direct.restriction || null,
  };
}

// ---------- 业务: 登录态/用户信息 ----------
function readCookieFromResponse(resp) {
  const candidates = [
    resp && resp.cookie,
    resp && resp.body && resp.body.cookie,
    resp && resp.body && resp.body.data && resp.body.data.cookie,
    resp && resp.body && resp.body.data && resp.body.data.cookies,
  ];
  for (const candidate of candidates) {
    const cookie = normalizeCookieHeader(candidate);
    if (cookie) return cookie;
  }
  return '';
}
function firstPositiveNumberFrom(objects, keys) {
  for (const obj of objects) {
    if (!obj || typeof obj !== 'object') continue;
    for (const key of keys) {
      const value = Number(obj[key]);
      if (Number.isFinite(value) && value > 0) return value;
    }
  }
  return 0;
}
function collectStringValues(value, out, depth) {
  if (depth > 4 || value == null) return out;
  if (typeof value === 'string') {
    if (value) out.push(value);
    return out;
  }
  if (Array.isArray(value)) {
    value.forEach(item => collectStringValues(item, out, depth + 1));
    return out;
  }
  if (typeof value === 'object') {
    Object.keys(value).forEach(key => collectStringValues(value[key], out, depth + 1));
  }
  return out;
}
function collectVipStringValues(value, out, depth) {
  if (depth > 4 || value == null) return out;
  if (Array.isArray(value)) {
    value.forEach(item => collectVipStringValues(item, out, depth + 1));
    return out;
  }
  if (typeof value !== 'object') return out;
  Object.keys(value).forEach(key => {
    const child = value[key];
    if (/vip|svip|member|associator|privilege|right|level|package|label|title|type/i.test(key)) {
      collectStringValues(child, out, depth + 1);
    } else if (child && typeof child === 'object') {
      collectVipStringValues(child, out, depth + 1);
    }
  });
  return out;
}
const neteaseVipInfoCache = new Map();
function activeNeteaseVipPackage(pkg) {
  if (!pkg || typeof pkg !== 'object') return false;
  const expire = Number(pkg.expireTime || pkg.expire_time || pkg.expire || pkg.endTime || 0) || 0;
  if (expire && expire < Date.now()) return false;
  return firstPositiveNumberFrom([pkg], ['vipLevel', 'vip_level', 'level', 'vipType', 'vip_type', 'vipCode', 'vip_code', 'status']) > 0;
}
async function fetchNeteaseVipInfo(userId) {
  userId = String(userId || '').trim();
  if (!userId || !userCookie) return null;
  const cached = neteaseVipInfoCache.get(userId);
  if (cached && Date.now() - cached.at < 5 * 60 * 1000) return cached.value;
  let body = null;
  try {
    const r = await vip_info_v2({ uid: userId, cookie: userCookie, timestamp: Date.now() });
    body = r && r.body ? r.body : r;
  } catch (e) {
    try {
      const r = await vip_info({ uid: userId, cookie: userCookie, timestamp: Date.now() });
      body = r && r.body ? r.body : r;
    } catch (err) {
      console.warn('[Login] vip_info failed:', err.message);
    }
  }
  if (body) neteaseVipInfoCache.set(userId, { at: Date.now(), value: body });
  return body;
}
function normalizeNeteaseVip(profile, account, extra) {
  profile = profile || {};
  account = account || {};
  extra = extra || {};
  const vipInfo = profile.vipInfo || profile.vipinfo || account.vipInfo || account.vipinfo || extra.vipInfo || extra.vipinfo || {};
  const vipExtra = extra.vipExtra || extra.vip_info || extra.vipInfoV2 || {};
  const vipData = vipExtra.data || vipExtra;
  const objects = [account, profile, vipInfo, extra, vipData];
  const vipType = firstPositiveNumberFrom(objects, [
    'vipType', 'vip_type', 'viptype', 'musicVipType', 'music_vip_type',
    'musicVipLevel', 'music_vip_level', 'redVipLevel', 'red_vip_level',
    'blackVipLevel', 'black_vip_level', 'luxuryVipLevel', 'luxury_vip_level',
  ]);
  const text = collectVipStringValues({ account, profile, vipInfo, extra, vipData }, [], 0).join(' ').toLowerCase();
  const redplus = vipData.redplus || vipData.redPlus || vipInfo.redplus || vipInfo.redPlus || extra.redplus || extra.redPlus;
  const associator = vipData.associator || vipInfo.associator || extra.associator;
  const musicPackage = vipData.musicPackage || vipData.music_package || vipInfo.musicPackage || vipInfo.music_package || extra.musicPackage || extra.music_package;
  const svipType = firstPositiveNumberFrom(objects, [
    'svipType', 'svip_type', 'superVipLevel', 'super_vip_level', 'superVipType', 'super_vip_type',
  ]);
  const svipFlag = objects.some(obj => obj && (
    obj.isSvip === true || obj.is_svip === true || obj.svip === true ||
    Number(obj.isSvip || obj.is_svip || obj.svip || obj.svipType || obj.svip_type || obj.superVipLevel || obj.super_vip_level || 0) > 0
  )) || /svip|supervip|super_vip|黑胶svip|超级会员/.test(text);
  const vipFlag = objects.some(obj => obj && (
    obj.isVip === true || obj.is_vip === true || obj.vip === true ||
    Number(obj.isVip || obj.is_vip || obj.vip || obj.vipFlag || obj.vipflag || 0) > 0
  )) || /vip|黑胶|会员/.test(text);
  const svipResolved = svipFlag || svipType > 0 || activeNeteaseVipPackage(redplus);
  const vipResolved = vipFlag || activeNeteaseVipPackage(associator) || activeNeteaseVipPackage(musicPackage);
  const isSvip = svipResolved;
  const isVip = isSvip || vipResolved || vipType > 0;
  const vipLevel = isSvip ? 'svip' : (isVip ? 'vip' : 'none');
  return {
    vipType,
    vipLevel,
    isVip,
    isSvip,
    vipLabel: vipLevel === 'svip' ? 'SVIP' : (vipLevel === 'vip' ? 'VIP' : '无VIP'),
  };
}
function normalizeLoginInfo(profile, account, extra) {
  profile = profile || {};
  account = account || {};
  const userId = profile.userId || profile.user_id || profile.id || account.userId || account.id || '';
  if (!(userId || userId === 0)) return { loggedIn: false };
  const vip = normalizeNeteaseVip(profile, account, extra);
  return {
    loggedIn: true,
    userId,
    nickname: profile.nickname || profile.userName || '网易云用户',
    avatar: profile.avatarUrl || profile.avatar || '',
    ...vip,
  };
}
async function enrichNeteaseLoginInfo(info, profile, account, extra) {
  if (!info || !info.loggedIn || !info.userId) return info;
  let vipExtra = null;
  try {
    vipExtra = await promiseWithTimeout(fetchNeteaseVipInfo(info.userId), 1800, 'NETEASE_VIP_INFO_TIMEOUT');
  } catch (err) {
    console.warn('[Login] vip info timeout:', err.code || err.message);
  }
  if (!vipExtra) return info;
  const vip = normalizeNeteaseVip(profile, account, { ...(extra || {}), vipExtra });
  return { ...info, ...vip };
}
function isNeteaseAuthInvalidPayload(payload) {
  const code = normalizeApiCode(payload);
  if (code === 301 || code === 401) return true;
  const msg = normalizeApiMessage(payload);
  return /未登录|需要登录|请先登录|login/i.test(msg) && code >= 300;
}
async function fetchNeteaseLoginInfo() {
  if (!userCookie) return { loggedIn: false, vipType: 0, vipLevel: 'none', isVip: false, isSvip: false, vipLabel: '无VIP' };

  // login_status 对二维码 cookie 的资料刷新通常更及时；失败时再降级到 user_account。
  try {
    const st = await promiseWithTimeout(login_status({ cookie: userCookie, timestamp: Date.now() }), 2400, 'NETEASE_LOGIN_STATUS_TIMEOUT');
    const body = st.body || {};
    const data = body.data || body;
    const profile = data.profile || body.profile;
    const account = data.account || body.account;
    const info = normalizeLoginInfo(profile, account, data);
    if (info.loggedIn) return await enrichNeteaseLoginInfo(info, profile, account, data);
  } catch (e) {
    console.warn('[Login] login_status failed:', e.message);
  }

  try {
    const acc = await promiseWithTimeout(user_account({ cookie: userCookie, timestamp: Date.now() }), 2400, 'NETEASE_ACCOUNT_STATUS_TIMEOUT');
    const body = acc.body || {};
    const info = normalizeLoginInfo(body.profile, body.account, body);
    if (info.loggedIn) return await enrichNeteaseLoginInfo(info, body.profile, body.account, body);
    if (isNeteaseAuthInvalidPayload(acc)) saveCookie('');
    return { loggedIn: false, hasCookie: !!userCookie, vipType: 0, vipLevel: 'none', isVip: false, isSvip: false, vipLabel: '无VIP' };
  } catch (e) {
    console.warn('[Login] account check failed:', e.message);
    return { loggedIn: false, hasCookie: !!userCookie, vipType: 0, vipLevel: 'none', isVip: false, isSvip: false, vipLabel: '无VIP' };
  }
}
const NETEASE_LOGIN_INFO_CACHE_TTL_MS = 30 * 1000;
let neteaseLoginInfoCache = { cookie: '', at: 0, value: null, promise: null };
function clearNeteaseLoginInfoCache() {
  neteaseLoginInfoCache = { cookie: '', at: 0, value: null, promise: null };
}
async function getLoginInfo() {
  if (!userCookie) return { loggedIn: false, vipType: 0, vipLevel: 'none', isVip: false, isSvip: false, vipLabel: '无VIP' };
  const cookieKey = userCookie;
  if (neteaseLoginInfoCache.cookie === cookieKey && neteaseLoginInfoCache.value && Date.now() - neteaseLoginInfoCache.at < NETEASE_LOGIN_INFO_CACHE_TTL_MS) {
    return neteaseLoginInfoCache.value;
  }
  if (neteaseLoginInfoCache.cookie === cookieKey && neteaseLoginInfoCache.promise) return neteaseLoginInfoCache.promise;
  const request = fetchNeteaseLoginInfo().then(info => {
    if (userCookie === cookieKey) {
      neteaseLoginInfoCache.cookie = cookieKey;
      neteaseLoginInfoCache.at = Date.now();
      neteaseLoginInfoCache.value = info;
    }
    return info;
  }).finally(() => {
    if (neteaseLoginInfoCache.cookie === cookieKey) neteaseLoginInfoCache.promise = null;
  });
  neteaseLoginInfoCache.cookie = cookieKey;
  neteaseLoginInfoCache.promise = request;
  return request;
}
async function getPlaybackLoginInfo() {
  try {
    return await promiseWithTimeout(getLoginInfo(), 800, 'NETEASE_PLAYBACK_LOGIN_INFO_TIMEOUT');
  } catch (err) {
    const stale = neteaseLoginInfoCache.cookie === userCookie && neteaseLoginInfoCache.value;
    if (stale) return stale;
    return { loggedIn: !!userCookie, hasCookie: !!userCookie, vipType: 0, vipLevel: 'none', isVip: false, isSvip: false, vipLabel: '无VIP', statusPending: true };
  }
}

function normalizeListenReportProvider(value) {
  value = String(value || '').trim().toLowerCase();
  if (value === 'qq' || value === 'kugou' || value === 'qishui' || value === 'spotify' || value === 'apple' || value === 'apple-music') return value === 'apple-music' ? 'apple' : value;
  return value === 'netease' || value === 'cloud' || value === 'song' ? 'netease' : '';
}

function listenReportSongId(provider, song) {
  song = song && typeof song === 'object' ? song : {};
  if (provider === 'qq') return String(song.qqId || song.mid || song.mediaMid || song.id || '');
  if (provider === 'kugou') return String(song.hash || song.mixSongId || song.providerSongId || song.id || '');
  if (provider === 'qishui') return String(song.providerSongId || song.trackId || song.id || '');
  if (provider === 'spotify') return String(song.spotifyId || song.providerSongId || song.id || '').replace(/^spotify:track:/i, '');
  if (provider === 'apple') return String(song.appleId || song.providerSongId || song.id || '');
  return String(song.id || song.providerSongId || '');
}

function validateListenReport(body) {
  body = body && typeof body === 'object' ? body : {};
  const song = body.song && typeof body.song === 'object' ? body.song : {};
  const provider = normalizeListenReportProvider(
    body.provider || song.provider || song.source || song.sourceKey || song.type || song.resolvedPlaybackProvider
  );
  const songId = listenReportSongId(provider, song);
  const sessionId = String(body.sessionId || '').trim().slice(0, 160);
  const listenMs = Math.max(0, Math.min(12 * 60 * 60 * 1000, Math.round(Number(body.listenMs) || 0)));
  const durationMs = Math.max(0, Math.min(12 * 60 * 60 * 1000, Math.round(Number(body.durationMs) || 0)));
  const cappedListenMs = durationMs > 0 ? Math.min(listenMs, durationMs + 2500) : listenMs;
  const requiredMs = durationMs > 0
    ? (durationMs <= 30000 ? durationMs * 0.8 : Math.min(30000, durationMs * 0.5))
    : 30000;
  const eligible = !!(
    provider &&
    songId &&
    sessionId.length >= 8 &&
    cappedListenMs >= Math.max(5000, requiredMs) &&
    song.type !== 'local' &&
    song.type !== 'podcast' &&
    song.source !== 'podcast' &&
    !song.trial
  );
  return {
    provider,
    song,
    songId,
    sessionId,
    listenMs: cappedListenMs,
    durationMs,
    requiredMs: Math.ceil(requiredMs),
    eligible,
    context: body.context && typeof body.context === 'object' ? body.context : {},
  };
}

async function handlePlatformListenReport(body) {
  const report = validateListenReport(body);
  const base = {
    provider: report.provider || 'unknown',
    songId: report.songId,
    sessionId: report.sessionId,
    listenMs: report.listenMs,
    durationMs: report.durationMs,
    eligible: report.eligible,
    localRecorded: true,
    platformSubmitted: false,
    historySynced: false,
    accountDurationSync: 'unsupported',
  };
  if (!report.eligible) {
    return Object.assign(base, {
      accepted: false,
      reason: 'LISTEN_REPORT_NOT_ELIGIBLE',
      requiredMs: report.requiredMs,
    });
  }

  let credential = '';
  if (report.provider === 'netease') credential = userCookie;
  else if (report.provider === 'qishui') credential = qishuiCookie;
  const journalKey = listenSyncJournalKey(report.provider, credential, report.sessionId);
  const previous = listenSyncJournal.entries[journalKey];
  if (previous) {
    return Object.assign(base, previous, {
      accepted: true,
      duplicate: true,
      platformSubmitted: true,
    });
  }

  if (report.provider === 'netease') {
    const info = await getLoginInfo();
    if (!info.loggedIn || !userCookie) {
      return Object.assign(base, { accepted: true, reason: 'NETEASE_LOGIN_REQUIRED' });
    }
    const rawSourceId = report.context.playlistId || report.context.id || report.context.sourceId || 0;
    const sourceId = /^\d+$/.test(String(rawSourceId || '')) ? String(rawSourceId) : 0;
    const result = await scrobble({
      id: report.songId,
      sourceid: sourceId,
      time: Math.max(1, Math.floor(report.listenMs / 1000)),
      cookie: userCookie,
      timestamp: Date.now(),
    });
    const code = normalizeApiCode(result);
    if (code !== 200) {
      const err = new Error(normalizeApiMessage(result) || 'NETEASE_SCROBBLE_FAILED');
      err.code = 'NETEASE_SCROBBLE_FAILED';
      err.statusCode = code;
      throw err;
    }
    const submitted = Object.assign(base, {
      accepted: true,
      platformSubmitted: true,
      accountDurationSync: 'submitted_unverified',
      platformCode: code,
    });
    rememberListenSyncSubmission(journalKey, submitted);
    return submitted;
  }

  if (report.provider === 'qishui') {
    if (!qishuiCookieHasLogin(qishuiCookie)) {
      return Object.assign(base, { accepted: true, reason: 'QISHUI_LOGIN_REQUIRED' });
    }
    await handleQishuiReportRecentlyPlayed(report.songId, qishuiCookie);
    const submitted = Object.assign(base, {
      accepted: true,
      platformSubmitted: true,
      historySynced: true,
      accountDurationSync: 'unsupported',
      note: 'Qishui accepted a recent-play item, but its PC endpoint carries no listening duration.',
    });
    rememberListenSyncSubmission(journalKey, submitted);
    return submitted;
  }

  return Object.assign(base, {
    accepted: true,
    reason: 'PLATFORM_DURATION_WRITE_UNAVAILABLE',
  });
}

// ====================================================================
//  HTTP Server
// ====================================================================
// ====================================================================
//  Smart Shuffle 候选池
// ====================================================================
// 这一层的职责**只有一个**: 回答"有哪些候选"。它**绝不打分**。
//
//   server.js            -> 有哪些候选?      (本段)
//   02c-shuffle-score.js -> 哪个更值得插?    (渲染端, 纯函数)
//   14-player-controls.js-> 什么时候真的用?  (渲染端, 目前 shadow)
//
// 三条红线:
//   1. 跨源归并**复用** neteaseSourceMatch* 这套实战验证过的指纹, 不另造。
//      尤其是版本令牌(live/cover/remix/伴奏...) —— 它是"同名同艺人≠同一录音"的唯一防线。
//   2. 不预测可播性。真正的可播性只有取直链时才知道, 这里不假装(playabilityVerified:false)。
//   3. 任何一个源失败都只影响它自己; 全失败返回空池, 不抛错炸掉渲染端。
// ====================================================================

// 个人歌单变化很慢, 而一次刷新要遍历四源全部歌单逐页取全(实测 ~11s) —— TTL 太短会周期性压满主进程
const SMART_SHUFFLE_POOL_TTL_MS = 10 * 60 * 1000;
const SMART_SHUFFLE_POOL_CACHE_MAX = 8;
const smartShufflePoolCache = new Map();

// 相似歌曲(发现层)缓存。**必须放在模块级** —— 放进请求处理函数里每次请求都会重建,
// 那正是四源资料库缓存早就存在的坑。
// 相似结果随种子变, TTL 比资料库短; 一个种子 30 分钟内基本不会变。
const SMART_SHUFFLE_SIMILAR_TTL_MS = 30 * 60 * 1000;
const SMART_SHUFFLE_SIMILAR_CACHE_MAX = 32;
const smartShuffleSimilarCache = new Map();

function smartShuffleSimilarCacheSet(key, value) {
  if (smartShuffleSimilarCache.size >= SMART_SHUFFLE_SIMILAR_CACHE_MAX) {
    const oldest = smartShuffleSimilarCache.keys().next();
    if (!oldest.done) smartShuffleSimilarCache.delete(oldest.value);
  }
  smartShuffleSimilarCache.set(key, { at: Date.now(), value: value });
}

// 网易云 simiSong 的一行 -> 与资料库候选**完全同构**的形状, 并打上发现层标记。
// 注意: 该接口的 score/popularity 字段实测等于热度(不是相似度), 不能拿来当质量阈值。
// "同艺人搜索"发现层: 有些源没有相似歌曲接口(QQ/酷狗/汽水), 但**都有搜索**。
// 用用户常听艺人的名字搜, 再按艺人名精确匹配 -> 得到"老艺人的其他歌"。
// 与网易云 simiSong(能给新艺人但易混翻唱)正好互补。
const smartShuffleArtistMoreCache = new Map();

function smartShuffleArtistMoreCacheSet(key, value) {
  if (smartShuffleArtistMoreCache.size >= SMART_SHUFFLE_SIMILAR_CACHE_MAX) {
    const oldest = smartShuffleArtistMoreCache.keys().next();
    if (!oldest.done) smartShuffleArtistMoreCache.delete(oldest.value);
  }
  smartShuffleArtistMoreCache.set(key, { at: Date.now(), value: value });
}

function smartShuffleNormalizeArtistName(value) {
  return String(value || '').toLowerCase().replace(/[\s·・._\-—()（）\[\]【】/\\&,，、]+/g, '');
}

// 精确到"艺人名之一相等", 不做包含匹配 —— 否则 "The Score" 会吃掉 "The Scorez"。
function smartShuffleArtistNameMatches(resultArtist, seedArtist) {
  const target = smartShuffleNormalizeArtistName(seedArtist);
  if (!target) return false;
  const parts = String(resultArtist || '').split(/\s*\/\s*|\s*&\s*|、|,/);
  return parts.some((part) => smartShuffleNormalizeArtistName(part) === target);
}

function smartShuffleArtistMoreCandidate(song, seedArtist, source) {
  song = song && typeof song === 'object' ? song : {};
  const provider = String(song.provider || song.source || source || '').trim();
  const artists = Array.isArray(song.artists) ? song.artists.map((a) => (a && a.name) || '').filter(Boolean) : [];
  const durationMs = Number(song.durationMs) || (Number(song.duration) > 0 ? Number(song.duration) * 1000 : 0);
  return {
    provider: provider,
    source: provider,
    id: String(song.id || song.mid || song.hash || ''),
    mid: String(song.mid || song.songmid || ''),
    name: String(song.name || ''),
    artist: String(song.artist || artists.join(' / ')),
    album: String(song.album || ''),
    albumId: String(song.albumId || song.albumMid || ''),
    durationMs: durationMs,
    cover: String(song.cover || ''),
    fee: Number(song.fee) || 0,
    // 同 smartShuffleSimilarCandidate: 不写 playable:false, 那会让插入计划整批丢弃
    crossSource: false,
    needsSourceSwitch: false,
    candidateSource: 'artist-more',
    seedArtist: String(seedArtist || ''),
    similaritySource: 'artist-search',
    fingerprint: 'fp:' + neteaseSourceMatchText(song.name || '') + '|'
      + neteaseSourceMatchText((song.artist || artists.join(' / '))) + '|'
      + Math.round(durationMs / 1000),
  };
}

function smartShuffleSimilarCandidate(song, seedId) {
  song = song && typeof song === 'object' ? song : {};
  const album = song.album || song.al || {};
  const artists = (song.artists || song.ar || []).map((a) => (a && a.name) || '').filter(Boolean);
  return {
    provider: 'netease',
    source: 'netease',
    id: String(song.id || ''),
    name: String(song.name || ''),
    artist: artists.join(' / '),
    album: String(album.name || ''),
    albumId: String(album.id || ''),
    durationMs: Number(song.duration || song.dt) || 0,
    cover: String(album.picUrl || ''),
    fee: Number(song.fee) || 0,
    // 注意: **不要**写 playable:false —— 插入计划会据此丢弃候选(见 02c "not-playable"),
    // 发现歌会被整批扔掉。这里如实表示"未验证"(undefined), 由取流端点最终判定。
    crossSource: false,
    needsSourceSwitch: false,
    candidateSource: 'similar',
    seedId: String(seedId || ''),
    similaritySource: 'netease-simi',
    // 与资料库候选同格式的跨源指纹: 主页"安全播放"要求拿到的不是裸歌名/艺人
    fingerprint: 'fp:' + neteaseSourceMatchText(song.name || '') + '|'
      + neteaseSourceMatchText(artists.join(' / ')) + '|'
      + Math.round((Number(song.duration || song.dt) || 0) / 1000),
  };
}

// 把任意源的标准化曲目映射成 neteaseSourceMatch* 期望的形状。
// 这一层是"复用指纹"的关键: 指纹逻辑一字不改, 只负责把输入喂对。
function smartShuffleMatchShape(song) {
  song = song && typeof song === 'object' ? song : {};
  const artists = Array.isArray(song.artists) ? song.artists : [];
  const ar = [];
  artists.forEach((artist) => {
    const id = String((artist && (artist.id || artist.artistId || artist.mid || artist.artistMid)) || '');
    const name = String((artist && (artist.name || artist.artistName)) || '');
    if (id || name) ar.push({ id: id, name: name });
  });
  if (!ar.length && song.artist) {
    String(song.artist).split(/\s*\/\s*|\s*,\s*|、|&/).forEach((name) => {
      const text = String(name || '').trim();
      if (text) ar.push({ id: '', name: text });
    });
  }
  const durationMs = Number(song.durationMs) || (Number(song.duration) || 0) * 1000 || 0;
  return {
    id: String(song.provider || '') + ':' + String(song.id || song.librarySongId || ''),
    name: song.name || song.title || '',
    ar: ar,
    alia: Array.isArray(song.alias) ? song.alias : [],
    dt: durationMs,
  };
}

// 候选可用性(保守): 只剔除**确定**不可用的, 不预测可播性。
function smartShuffleCandidateUsable(song) {
  if (!song || typeof song !== 'object') return false;
  if (!song.id && !song.mid && !song.hash && !song.librarySongId) return false;
  if (song.trial === true) return false;
  const ms = Number(song.durationMs) || 0;
  if (ms > 0 && (ms < 60 * 1000 || ms > 15 * 60 * 1000)) return false;
  return true;
}

// 跨源归并。
// 先用归一化曲名分块(指纹的第一道硬门槛就是"曲名完全相等", 所以分块不会漏配),
// 再在块内两两跑 neteaseSourceMatchCandidateScore —— 版本令牌/艺人/时长/指纹全在里面。
// 分块是必须的: 个人库上千首, 不做分块的 O(n^2) 会拖住主进程。
function smartShuffleMergeCandidates(list) {
  const blocks = new Map();
  (Array.isArray(list) ? list : []).forEach((song) => {
    const key = neteaseSourceMatchText(song && (song.name || song.title));
    if (!key) return;
    if (!blocks.has(key)) blocks.set(key, []);
    blocks.get(key).push(song);
  });
  const clusters = [];
  blocks.forEach((songs) => {
    const pool = songs.slice();
    while (pool.length) {
      const seed = pool.shift();
      const members = [seed];
      const seedShape = smartShuffleMatchShape(seed);
      for (let i = pool.length - 1; i >= 0; i--) {
        let score = -1;
        try { score = neteaseSourceMatchCandidateScore(seedShape, smartShuffleMatchShape(pool[i])); }
        catch (_) { score = -1; }
        if (score >= 0) members.push(pool.splice(i, 1)[0]);
      }
      clusters.push(members);
    }
  });
  return clusters;
}

// provider 优先级: 只决定"同一首歌从哪个源播", 不影响评分。
const SMART_SHUFFLE_PROVIDER_ORDER = ['netease', 'qq', 'kugou', 'qishui'];

function smartShuffleBuildCandidate(members) {
  const songs = members.slice().sort((a, b) => {
    return SMART_SHUFFLE_PROVIDER_ORDER.indexOf(a.provider) - SMART_SHUFFLE_PROVIDER_ORDER.indexOf(b.provider);
  });
  const primary = songs[0] || {};
  const candidate = Object.assign({}, primary);
  candidate.sources = songs.map((song) => ({
    provider: song.provider || '',
    id: song.id || '',
    mid: song.mid || song.songmid || '',
    hash: song.hash || '',
    mediaMid: song.mediaMid || '',
    albumId: song.albumId || '',
    durationMs: Number(song.durationMs) || 0,
  }));
  candidate.crossSource = candidate.sources.length > 1;
  candidate.needsSourceSwitch = candidate.crossSource;
  candidate.candidateSource = 'personal-playlists';
  // 试听风险: 只**标记**不过滤。
  // 实测网易云 VIP 曲目在没有会员时只返回 30 秒片段(restriction.category='trial_only'),
  // 而账号的 isVip 标志并不可信(实测 isVip=true 仍然只给试听) —— 所以逐首探测不现实,
  // 只能按 fee 做启发式标记, 交给评分层降权, 并在影子日志里报数。
  candidate.fee = (candidate.fee === undefined || candidate.fee === null) ? null : Number(candidate.fee);
  candidate.trialRisk = Number(candidate.fee) > 0;
  candidate.fingerprint = 'fp:' + neteaseSourceMatchText(primary.name || primary.title) +
    '|' + neteaseSourceMatchText(primary.artist) +
    '|' + Math.round((Number(primary.durationMs) || 0) / 1000);
  return candidate;
}

// 从整池里按 limit 切出本次响应(缓存的是全量, 不是某一档 limit 的结果)
function smartShuffleSlicePool(value, limit) {
  const candidates = (value.candidates || []).slice(0, limit);
  return Object.assign({}, value, {
    counts: Object.assign({}, value.counts, { returned: candidates.length }),
    candidates: candidates
  });
}

function smartShufflePoolCacheSet(key, value) {
  if (smartShufflePoolCache.size >= SMART_SHUFFLE_POOL_CACHE_MAX) {
    const oldest = smartShufflePoolCache.keys().next();
    if (!oldest.done) smartShufflePoolCache.delete(oldest.value);
  }
  smartShufflePoolCache.set(key, { at: Date.now(), value: value });
}

function loginEasterEggGateUnlocked() {
  if (!LOGIN_EASTER_EGG_GATE_FILE) return true;
  try {
    const state = JSON.parse(fs.readFileSync(LOGIN_EASTER_EGG_GATE_FILE, 'utf8')) || {};
    return state.gateVersion === LOGIN_EASTER_EGG_GATE_VERSION &&
      state.cookieResetVersion === LOGIN_EASTER_EGG_GATE_VERSION &&
      state.resetComplete === true &&
      state.unlocked === true;
  } catch (_) {
    return false;
  }
}

// ============================================================
// 资料库聚合缓存（模块级）
//
// 这四个缓存**曾经声明在下面的请求处理函数体内** —— 该函数每个请求都会重新执行，
// 于是「5 分钟 TTL」从未生效：每次打开网易云都要重扫 3 个歌单的全部曲目（实测 5.4s），
// 酷狗 / QQ / 汽水同理。移到模块级后同一进程内跨请求复用，TTL 到期才重取。
//
// 注意：这些是**进程内**缓存，重启即失效（落盘持久化尚未实现）。
// ============================================================
const NETEASE_LIB_TTL_MS = 5 * 60 * 1000;
const neteaseLibrarySongsCache = new Map();
const KUGOU_LIB_TTL_MS = 5 * 60 * 1000;
const kugouLibraryCache = new Map();
const QISHUI_LIB_TTL_MS = 5 * 60 * 1000;
const qishuiLibraryCache = new Map();
const QQ_LIB_TTL_MS = 5 * 60 * 1000;
const qqLibraryCache = new Map();

const server = http.createServer(async (req, res) => {
  refreshConfiguredCookieStores(false);
  const url = new URL(req.url, 'http://localhost:' + PORT);
  const pn = url.pathname;

  if (LOGIN_EASTER_EGG_PROTECTED_ROUTES.has(pn) && !loginEasterEggGateUnlocked()) {
    sendJSON(res, {
      ok: false,
      unlocked: false,
      error: 'LOGIN_EASTER_EGG_LOCKED',
      message: '请先完成登录彩蛋解锁。',
    }, 423);
    return;
  }

  if (pn === '/api/app/version') {
    sendJSON(res, {
      name: APP_PACKAGE.name || 'mineradio',
      productName: APP_PACKAGE.productName || 'Mineradio',
      version: APP_VERSION,
      update: {
        provider: UPDATE_CONFIG.provider,
        configured: UPDATE_CONFIG.configured,
        owner: UPDATE_CONFIG.owner,
        repo: UPDATE_CONFIG.repo,
        preview: UPDATE_CONFIG.preview,
        manifestOverride: !!UPDATE_CONFIG.manifest,
      },
    });
    return;
  }

  if (pn === '/api/platform/capabilities') {
    const spotifyStatus = await handleSpotifyStatus().catch(() => ({ loggedIn: false, capabilities: {} }));
    sendJSON(res, {
      netease: {
        playlists: true, likeRead: true, likeWrite: true, albumRead: true,
        albumCollect: true, commentsRead: true, commentsWrite: true,
        listenReport: 'experimental-unverified',
      },
      qq: {
        playlists: true, likeRead: true, likeWrite: false, albumRead: true,
        albumCollect: false, commentsRead: true, commentsWrite: false,
        listenReport: false,
      },
      kugou: {
        playlists: true, likeRead: true, likeWrite: true, albumRead: false,
        albumCollect: false, commentsRead: false, commentsWrite: false,
        listenReport: false,
      },
      qishui: {
        playlists: true, likeRead: true, likeWrite: qishuiCookieHasLogin(qishuiCookie),
        albumRead: false, albumCollect: qishuiCookieHasLogin(qishuiCookie),
        commentsRead: qishuiCookieHasLogin(qishuiCookie), commentsWrite: qishuiCookieHasLogin(qishuiCookie),
        recentPlayReport: qishuiCookieHasLogin(qishuiCookie), listenReport: false,
      },
      spotify: {
        playlists: true, likeRead: true,
        likeWrite: !!(spotifyStatus.capabilities && spotifyStatus.capabilities.likeWrite),
        playlistWrite: !!(spotifyStatus.capabilities && spotifyStatus.capabilities.playlistWrite),
        albumRead: true,
        albumCollect: !!(spotifyStatus.capabilities && spotifyStatus.capabilities.likeWrite),
        commentsRead: false, commentsWrite: false, listenReport: false,
        missingWriteScopes: spotifyStatus.missingWriteScopes || [],
      },
      apple: {
        playlists: true, likeRead: true,
        likeWrite: true,
        playlistWrite: false,
        albumRead: true,
        albumCollect: true,
        commentsRead: false, commentsWrite: false, listenReport: false,
      },
    });
    return;
  }

  if (pn === '/api/listen/report') {
    try {
      if (req.method !== 'POST') {
        sendJSON(res, { accepted: false, error: 'METHOD_NOT_ALLOWED' }, 405);
        return;
      }
      const body = await readRequestBody(req);
      sendJSON(res, await handlePlatformListenReport(body));
    } catch (err) {
      console.error('[ListenReport]', err);
      sendJSON(res, {
        accepted: false,
        platformSubmitted: false,
        error: err.code || err.message,
        message: err.message,
      }, Number(err.statusCode) === 401 ? 401 : 502);
    }
    return;
  }

  if (pn === '/api/listen/total') {
    try {
      const provider = normalizeListenReportProvider(url.searchParams.get('provider') || 'netease');
      if (provider !== 'netease') {
        sendJSON(res, { provider, supported: false, accountDurationSync: 'unsupported' });
        return;
      }
      const info = await requireLogin(res);
      if (!info) return;
      const result = await listen_data_total({ cookie: userCookie, timestamp: Date.now() });
      sendJSON(res, {
        provider: 'netease',
        supported: true,
        readOnly: true,
        body: result.body || result,
      });
    } catch (err) {
      console.error('[ListenTotal]', err);
      sendJSON(res, { provider: 'netease', supported: true, error: err.message }, 500);
    }
    return;
  }

  if (pn === '/api/update/latest') {
    try {
      sendJSON(res, await fetchLatestUpdateInfo());
    } catch (err) {
      sendJSON(res, {
        ...localUpdateFallback(err.message || 'Update check failed', { configured: UPDATE_CONFIG.configured }),
        error: err.message || 'Update check failed',
      });
    }
    return;
  }

  if (
    pn === '/api/update/download'
    || pn === '/api/update/download/status'
    || pn === '/api/update/patch'
    || pn === '/api/update/patch/status'
  ) {
    sendJSON(res, {
      ok: false,
      externalOnly: true,
      error: 'UPDATE_EXTERNAL_ONLY',
      message: 'Mineradio 已停用客户端本地下载与快速补丁，请使用外部下载页面。',
    }, 410);
    return;
  }

  if (pn === '/api/beatmap/cache/status') {
    const info = beatCacheRootInfo();
    sendJSON(res, {
      enabled: info.allowed && info.available,
      dir: info.dir,
      drive: info.drive,
      reason: !info.allowed ? 'C_DRIVE_DISABLED' : (!info.available ? 'TARGET_DRIVE_UNAVAILABLE' : ''),
      mode: info.allowed && info.available ? 'disk' : 'memory-only',
    });
    return;
  }

  // Cuefield only consumes Mineradio's existing local beat-map cache. It never
  // receives account cookies, song files, or playback URLs on this route.
  if (pn === '/api/cuefield/transition') {
    if (req.method !== 'POST') {
      sendJSON(res, { ok: false, error: 'METHOD_NOT_ALLOWED' }, 405);
      return;
    }
    try {
      const body = await readRequestBody(req);
      const plan = planCuefieldTransitionFromCache({
        fromKey: body.fromKey,
        toKey: body.toKey,
        fromLrc: body.fromLrc,
        toLrc: body.toLrc,
        exitBias: body.exitBias || 'late',
        maxEntryTime: Math.max(8, Math.min(32, Number(body.maxEntryTime) || 32)),
        readBeatMapCache,
      });
      sendJSON(res, plan);
    } catch (err) {
      sendJSON(res, {
        ok: false,
        error: err && (err.code || err.message) || 'CUEFIELD_TRANSITION_FAILED',
      }, 400);
    }
    return;
  }

  // Feedback remains on this computer under Electron userData. The fan project's
  // optional remote-feedback module is intentionally not wired into Mineradio.
  if (pn === '/api/cuefield/feedback') {
    if (req.method === 'GET') {
      try {
        sendJSON(res, { ok: true, stats: readCuefieldFeedbackStats(CUEFIELD_FEEDBACK_FILE) });
      } catch (err) {
        sendJSON(res, { ok: false, error: err.message || 'CUEFIELD_FEEDBACK_READ_FAILED' }, 500);
      }
      return;
    }
    if (req.method === 'POST') {
      try {
        const body = await readRequestBody(req);
        const record = appendCuefieldFeedback(CUEFIELD_FEEDBACK_FILE, body);
        sendJSON(res, { ok: true, record });
      } catch (err) {
        sendJSON(res, { ok: false, error: err.code || err.message || 'CUEFIELD_FEEDBACK_SAVE_FAILED' }, 400);
      }
      return;
    }
    sendJSON(res, { ok: false, error: 'METHOD_NOT_ALLOWED' }, 405);
    return;
  }

  if (pn === '/api/beatmap/cache') {
    if (req.method === 'GET') {
      const key = url.searchParams.get('key') || '';
      try {
        const entry = readBeatMapCache(key);
        sendJSON(res, entry
          ? { ok: true, hit: true, key: entry.key || key, map: entry.map, meta: entry.meta || {}, savedAt: entry.savedAt || 0 }
          : { ok: true, hit: false, key });
      } catch (err) {
        const info = err.info || beatCacheRootInfo();
        sendJSON(res, {
          ok: false,
          hit: false,
          enabled: false,
          mode: 'memory-only',
          key,
          reason: err.code || err.message || 'BEAT_CACHE_READ_FAILED',
          dir: info.dir,
        });
      }
      return;
    }

    if (req.method === 'POST') {
      try {
        const body = await readRequestBody(req);
        sendJSON(res, writeBeatMapCache(body));
      } catch (err) {
        const info = err.info || beatCacheRootInfo();
        sendJSON(res, {
          ok: false,
          enabled: false,
          mode: 'memory-only',
          reason: err.code || err.message || 'BEAT_CACHE_WRITE_FAILED',
          dir: info.dir,
        });
      }
      return;
    }

    sendJSON(res, { ok: false, error: 'METHOD_NOT_ALLOWED' }, 405);
    return;
  }

  if (pn === '/api/discover/home') {
    try {
      sendJSON(res, await handleDiscoverHome());
    } catch (err) {
      console.error('[DiscoverHome]', err);
      sendJSON(res, { error: err.message, loggedIn: false, dailySongs: [], playlists: [], podcasts: [] }, 500);
    }
    return;
  }

  if (pn === '/api/weather/radio') {
    try {
      const data = await buildWeatherRadio({
        city: url.searchParams.get('city') || url.searchParams.get('q') || '',
        lat: url.searchParams.get('lat'),
        lon: url.searchParams.get('lon'),
        timezone: url.searchParams.get('timezone') || '',
      });
      sendJSON(res, data);
    } catch (err) {
      console.error('[WeatherRadio]', err);
      sendJSON(res, {
        ok: false,
        error: err.message,
        weather: null,
        radio: { title: '天气电台', subtitle: '天气暂时没有回来，可以先听今日推荐。', seedQueries: [], songs: [] },
      }, 500);
    }
    return;
  }

  if (pn === '/api/weather/ip-location') {
    try {
      sendJSON(res, { ok: true, location: await fetchIpWeatherLocation() });
    } catch (err) {
      console.error('[WeatherIpLocation]', err);
      sendJSON(res, { ok: false, error: err.message, location: null }, 500);
    }
    return;
  }

  // ---------- 搜索 ----------
  if (pn === '/api/search') {
    try {
      const kw    = url.searchParams.get('keywords') || '';
      const limit = Math.max(1, Math.min(50, parseInt(url.searchParams.get('limit') || '20', 10) || 20));
      const offset = Math.max(0, parseInt(url.searchParams.get('offset') || '0', 10) || 0);
      const songs = await handleSearch(kw, limit, offset);
      sendJSON(res, { songs, offset, limit, nextOffset: offset + songs.length, hasMore: songs.length >= limit });
    } catch (err) { console.error('[Search]', err); sendJSON(res, { error: err.message, songs: [] }, 500); }
    return;
  }

  if (pn === '/api/qq/search') {
    try {
      const kw = url.searchParams.get('keywords') || '';
      const limit = Math.max(4, Math.min(30, parseInt(url.searchParams.get('limit') || '12', 10) || 12));
      const offset = Math.max(0, parseInt(url.searchParams.get('offset') || '0', 10) || 0);
      const songs = await handleQQSearch(kw, limit, offset);
      sendJSON(res, { provider: 'qq', songs, offset, limit, nextOffset: offset + songs.length, hasMore: songs.length >= limit });
    } catch (err) {
      console.error('[QQSearch]', err);
      sendJSON(res, { provider: 'qq', error: err.message, songs: [] }, 500);
    }
    return;
  }

  if (pn === '/api/kugou/search') {
    try {
      const kw = url.searchParams.get('keywords') || '';
      const limit = Math.max(4, Math.min(20, parseInt(url.searchParams.get('limit') || '12', 10) || 12));
      const offset = Math.max(0, parseInt(url.searchParams.get('offset') || '0', 10) || 0);
      const songs = await handleKugouSearch(kw, limit, kugouCookie, offset);
      sendJSON(res, { provider: 'kugou', songs, offset, limit, nextOffset: offset + songs.length, hasMore: songs.length >= limit });
    } catch (err) {
      console.error('[KugouSearch]', err);
      sendJSON(res, { provider: 'kugou', error: err.message, songs: [] }, 500);
    }
    return;
  }

  if (pn === '/api/kugou/recommendations') {
    try {
      const limit = Math.max(4, Math.min(20, parseInt(url.searchParams.get('limit') || '12', 10) || 12));
      sendJSON(res, await handleKugouGuessLike(kugouCookie, limit));
    } catch (err) {
      console.error('[KugouRecommendations]', err);
      sendJSON(res, { provider: 'kugou', error: err.message, songs: [] }, 500);
    }
    return;
  }

  // ---- Spotify → 音乐资料库（与其它五个源同形）----
  // 个人库 = 喜欢的歌曲 + 全部歌单的曲目（去重）。
  // 实测曲目对象已带 albumId/artists[]/cover/duration，与其它源一一对应。
  // ---- Spotify 资料库：落盘缓存 + 节流 + 增量同步 ----
  // 最初的实现每次请求都现场重拉（索引一次 40+ 次 API 调用），很快吃到 429，
  // 而且越重试越糟。现在改为：**先落盘，增量同步，全程节流**。
  const spotifyThrottle = createThrottle({ minIntervalMs: 120 });
  let spotifyCacheEngine = null;

  function spotifyEngine() {
    if (spotifyCacheEngine) return spotifyCacheEngine;
    spotifyCacheEngine = createSpotifyLibraryCache({
      throttle: spotifyThrottle,
      adapter: spotifyLibrary,
      // 歌单列表：Spotify 每页上限 50，这里按 50 分页取全
      listPlaylists: async function (o) {
        const out = [];
        let offset = 0;
        for (let guard = 0; guard < 40; guard += 1) {
          const page = await handleSpotifyUserPlaylists({ limit: 50, offset: offset });
          const items = (page && page.playlists) || [];
          if (!items.length) break;
          items.forEach(function (pl) {
            // snapshot_id 由 handleSpotifyUserPlaylists 透传（若无则为空 -> 每次都重拉）
            out.push(pl);
          });
          const total = Number(page && page.total) || 0;
          if (total && out.length >= total) break;
          if (!(page && page.hasMore)) break;
          offset += items.length;
        }
        return { playlists: out, total: out.length };
      },
      playlistTracks: function (id, o) {
        return handleSpotifyPlaylistTracks(String(id).replace(/^sp:/, ''), { limit: o.limit, offset: o.offset });
      },
      // 喜欢的歌曲：走 /me/tracks 的 after 游标（Spotify 原生增量语义）。
      // 不能用 offset 深翻 —— 那是 O(n) 且容易漏；after 只取新增。
      // 直接用 spotifyUserGet（既有 handler 不透传 after，也不回传游标）。
      savedTracks: async function (o) {
        const st = await handleSpotifyStatus();
        const params = { limit: o.limit, market: (st && st.market) || 'US' };
        if (o.after) params.after = o.after;
        let page = null;
        try {
          page = await spotifyUserGet('/me/tracks', params, { timeoutMs: 12000 });
        } catch (err) {
          const detail = typeof spotifyErrorDetails === 'function' ? spotifyErrorDetails(err) : {};
          throw Object.assign(new Error('SPOTIFY_SAVED_TRACKS_FAILED'), detail, { statusCode: detail.statusCode });
        }
        const items = (page && page.items) || [];
        let maxAt = String(o.after || '');
        items.forEach(function (it) {
          const at = String((it && it.added_at) || '');
          if (at && at > maxAt) maxAt = at;
        });
        return {
          tracks: items.map(function (it) { return (it && it.track) || null; }).filter(Boolean),
          total: Number(page && page.total) || 0,
          hasMore: !!(page && page.next),
          cursor: maxAt,
        };
      },
      savedAlbums: async function (o) {
        const page = await spotifyUserGet('/me/albums', { limit: o.limit, offset: o.offset }, { timeoutMs: 12000 });
        return { items: (page && page.items) || [], next: page && page.next };
      },
    });
    spotifyCacheEngine.loadFromDisk();
    return spotifyCacheEngine;
  }

  // ---- Spotify 资料库：**一律从本地缓存读**，只有 /library/sync 才打 Spotify ----
  function buildSpotifyIndex() {
    const eng = spotifyEngine();
    const songs = eng.songs();
    const playlists = eng.playlists();
    const byId = new Map();
    eng.savedAlbumCards().forEach(function (a) { byId.set(String(a.albumId), a); });
    spotifyLibrary.albumsFromSongs(songs).forEach(function (a) {
      if (!byId.has(String(a.albumId))) byId.set(String(a.albumId), a);
    });
    const albums = Array.from(byId.values()).map(spotifyLibrary.toAppleShapedAlbumCard).filter(Boolean);
    return {
      ok: true,
      provider: 'spotify',
      playlists: playlists,
      songs: songs,
      savedSongIds: songs.map(function (x) { return x.librarySongId; }),
      albums: albums,
      counts: { playlists: playlists.length, songs: songs.length, albums: albums.length },
      cache: eng.stats(),
    };
  }

  // 同步：分页 + 节流 + 增量。**这是唯一会打 Spotify 的资料库入口**。
  // 首次调用做全量（逐歌单按 snapshot 增量、喜欢的歌曲用 after 游标），
  // 之后重复调用只会取新增。
  if (pn === '/api/spotify/library/sync') {
    try {
      const eng = spotifyEngine();
      const wantFull = url.searchParams.get('full') === '1';
      const out = await eng.sync({ full: wantFull });
      if (!out.ok && out.error === 'RATE_LIMITED') {
        // 如实告知限流与退避剩余时间，不谎报失败原因，也不继续猛打
        sendJSON(res, {
          ok: false,
          error: 'RATE_LIMITED',
          message: 'Spotify 限流中，已暂停请求。已缓存的数据仍可浏览。',
          cache: eng.stats(),
        }, 429);
        return;
      }
      sendJSON(res, Object.assign({ provider: 'spotify' }, out));
    } catch (err) {
      console.error('[SpotifyLibrarySync]', err);
      sendJSON(res, { ok: false, error: err.message, provider: 'spotify' }, 500);
    }
    return;
  }

  // 缓存状态（不触发任何网络请求）
  if (pn === '/api/spotify/library/cache') {
    try {
      const eng = spotifyEngine();
      eng.loadFromDisk();
      sendJSON(res, { ok: true, provider: 'spotify', cache: eng.stats() });
    } catch (err) {
      sendJSON(res, { ok: false, error: err.message }, 500);
    }
    return;
  }

  if (pn === '/api/spotify/library/index') {
    try {
      // **不再先探测登录态**：读缓存不需要网络。先前用 loggedIn 做门禁，
      // 结果登录探测一旦失败（限流/断网），本地已缓存的数据也读不出来了 ——
      // 盘上有 829 首却返回 0。登录与否让 /status 和 /library/sync 去说。
      // 有缓存就直接返回（零网络）；没有缓存则返回空索引并提示去同步，
      // 绝不在读路径上现场重拉 —— 那正是之前吃 429 的原因。
      const eng = spotifyEngine();
      eng.loadFromDisk();
      const stats0 = eng.stats();
      if (!stats0.tracks && !stats0.playlists) {
        sendJSON(res, {
          ok: true,
          provider: 'spotify',
          albums: [], playlists: [], songs: 0,
          needsSync: true,
          message: 'Spotify 资料库尚未同步到本地。',
          cache: stats0,
        });
        return;
      }
      sendJSON(res, buildSpotifyIndex());
    } catch (err) {
      console.error('[SpotifyLibraryIndex]', err);
      sendJSON(res, { ok: false, error: err.message, provider: 'spotify', albums: [], playlists: [], songs: 0 }, 500);
    }
    return;
  }

  if (pn === '/api/spotify/library/playlist/tracks') {
    try {
      const pidRaw = String(url.searchParams.get('id') || '').trim();
      const pid = pidRaw.replace(/^sp:/, '');
      if (!pid) { sendJSON(res, { ok: false, error: 'MISSING_PLAYLIST_ID', tracks: [] }, 400); return; }
      const eng = spotifyEngine();
      const tracks = eng.playlistTracks(pid);
      const meta = eng.playlists().filter(function (p) { return String(p.id) === pid; })[0] || {};
      sendJSON(res, {
        ok: true,
        provider: 'spotify',
        playlist: { id: 'sp:' + pid, name: meta.name || '', trackCount: tracks.length },
        tracks: tracks,
        total: tracks.length,
        truncated: false,
        fromCache: true,
      });
    } catch (err) {
      console.error('[SpotifyPlaylistTracksLib]', err);
      sendJSON(res, { ok: false, error: err.message, provider: 'spotify', tracks: [] }, 500);
    }
    return;
  }

  // Spotify 专辑曲目：**只显示已收藏的曲目**（与其它源的资料库语义一致）
  if (pn === '/api/spotify/library/album/tracks') {
    try {
      const aid = String(url.searchParams.get('id') || '').replace(/^sp:/, '').trim();
      if (!aid) { sendJSON(res, { error: 'MISSING_ALBUM_ID', tracks: [] }, 400); return; }
      const eng = spotifyEngine();
      const mine = eng.songs().filter(function (t) { return String(t.albumId) === aid; });
      const meta = eng.savedAlbumCards().filter(function (a) { return String(a.albumId) === aid; })[0] || {};
      const cover = (mine[0] && mine[0].cover) || meta.cover || '';
      sendJSON(res, {
        ok: true,
        provider: 'spotify',
        albumTotal: mine.length,
        savedTotal: mine.length,
        album: {
          id: 'sp:' + aid,
          name: meta.name || (mine[0] && mine[0].albumName) || '',
          artist: meta.artist || (mine[0] && mine[0].artist) || '',
          cover: cover,
          releaseDate: meta.releaseDate || '',
          // Spotify 不提供专辑简介 -> 留空，前端整块隐藏（不编造）
          description: '',
        },
        tracks: mine,
        total: mine.length,
        fromCache: true,
      });
    } catch (err) {
      console.error('[SpotifyAlbumTracksLib]', err);
      sendJSON(res, { error: err.message, provider: 'spotify', tracks: [] }, 500);
    }
    return;
  }

  // Spotify 资料库艺人（从缓存聚合；头像走缓存，只对没缓存的补）
  if (pn === '/api/spotify/library/artists') {
    try {
      // 同样不探测登录态：艺人列表来自本地缓存
      const eng = spotifyEngine();
      const artists = spotifyLibrary.artistsFromSongs(eng.songs());
      // 先用缓存里的头像
      artists.forEach(function (a) {
        const img = eng.getArtistImage(a.artistId);
        if (img) { a.image = img; a.hasImage = true; a.imageRule = 'spotify-artist-image'; }
      });
      // enrich：对**没有缓存头像**的补取，节流 + 低并发；限流即停，不硬撑
      const wantEnrich = url.searchParams.get('enrich') !== '0';
      let enriched = 0;
      let rateLimited = false;
      if (wantEnrich) {
        const need = artists.filter(function (a) { return a.artistId && !a.hasImage; }).slice(0, 40);
        const CONC = 3;
        let cursor = 0;
        let stopEnrich = false;
        async function worker() {
          while (cursor < need.length) {
            if (rateLimited) return;
            const a = need[cursor]; cursor += 1;
            try {
              const info = await spotifyThrottle.run(function () {
                return spotifyUserGet('/artists/' + encodeURIComponent(a.artistId), null, { timeoutMs: 9000 });
              });
              const img = ((info && info.images) || [])[0];
              const url2 = (img && img.url) ? String(img.url) : '';
              eng.setArtistImage(a.artistId, url2);
              if (url2) { a.image = url2; a.hasImage = true; a.imageRule = 'spotify-artist-image'; }
              enriched += 1;
            } catch (err) {
              // 限流：**停止**本轮补取并如实上报，不重试轰炸
              stopEnrich = true;
              rateLimited = true;
              spotifyThrottle.noteRateLimit(Number(err && err.retryAfterSeconds) * 1000 || 1000);
              return;
            }
          }
        }
        const ws = [];
        for (let i = 0; i < Math.min(CONC, need.length); i += 1) ws.push(worker());
        await Promise.all(ws);
        eng.persist();
      }
      sendJSON(res, {
        ok: true,
        provider: 'spotify',
        artists: artists,
        total: artists.length,
        withImage: artists.filter(function (x) { return x.hasImage; }).length,
        songTotal: eng.songs().length,
        enriched: enriched,
        rateLimited: rateLimited,
        fromCache: true,
      });
    } catch (err) {
      console.error('[SpotifyLibraryArtists]', err);
      sendJSON(res, { ok: false, error: err.message, provider: 'spotify', artists: [], total: 0 }, 500);
    }
    return;
  }

  // Spotify 艺人详情：从缓存聚合（零网络），头像优先用缓存
  if (pn === '/api/spotify/library/artist/detail') {
    try {
      const aid = String(url.searchParams.get('id') || '').replace(/^sp:/, '').trim();
      if (!aid) { sendJSON(res, { ok: false, error: 'MISSING_ARTIST_ID' }, 400); return; }
      const eng = spotifyEngine();
      const mine = eng.songs().filter(function (sg) {
        if (String(sg.artistId || '') === aid) return true;
        return (sg.artists || []).some(function (a) { return String(a && a.id) === aid; });
      });
      let name = String(url.searchParams.get('name') || '');
      if (!name) name = (mine[0] && mine[0].artist) || '';
      const byAlbum = new Map();
      mine.forEach(function (sg) {
        const key = String(sg.albumId || '');
        if (!key) return;
        if (!byAlbum.has(key)) byAlbum.set(key, { albumId: key, name: sg.albumName || '未命名专辑', cover: sg.cover || '', songCount: 0 });
        const rec = byAlbum.get(key);
        rec.songCount += 1;
        if (!rec.cover && sg.cover) rec.cover = sg.cover;
      });
      const releases = Array.from(byAlbum.values()).map(function (r) {
        return { libraryAlbumId: 'sp:' + r.albumId, name: r.name, cover: r.cover, releaseDate: '', songCount: r.songCount, type: 'album' };
      });
      const image = eng.getArtistImage(aid);
      sendJSON(res, {
        ok: true,
        provider: 'spotify',
        artistId: 'sp:' + aid,
        name: name,
        genres: [],
        image: image,
        hasImage: !!image,
        imageRule: image ? 'spotify-artist-image' : '',
        // Spotify 没有艺人简介接口 -> 不编造
        wiki: null,
        wikiLang: '',
        songTotal: mine.length,
        releaseTotal: releases.length,
        sections: { album: releases, single: [], ep: [], unknown: [] },
        fromCache: true,
      });
    } catch (err) {
      console.error('[SpotifyArtistDetailLib]', err);
      sendJSON(res, { ok: false, error: err.message, provider: 'spotify' }, 500);
    }
    return;
  }

  if (pn === '/api/spotify/status') {
    try {
      sendJSON(res, await handleSpotifyStatus());
    } catch (err) {
      console.error('[SpotifyStatus]', err);
      sendJSON(res, { provider: 'spotify', configured: false, loggedIn: false, error: err.message }, 500);
    }
    return;
  }

  if (pn === '/api/spotify/config') {
    try {
      if (req.method !== 'POST') {
        sendJSON(res, { provider: 'spotify', ok: false, error: 'METHOD_NOT_ALLOWED' }, 405);
        return;
      }
      const body = await readRequestBody(req);
      const saved = saveSpotifyConfig(body);
      const status = await handleSpotifyStatus();
      sendJSON(res, Object.assign({}, status, saved, {
        ok: true,
        configured: true,
        oauthConfigured: true,
        message: status.loggedIn
          ? status.message
          : 'Spotify Client ID 已保存，可打开官方 OAuth 授权。'
      }));
    } catch (err) {
      console.error('[SpotifyConfig]', err);
      const missing = err && err.missing || [];
      sendJSON(res, {
        provider: 'spotify',
        ok: false,
        configured: getSpotifyConfig().configured,
        loggedIn: false,
        error: err.code || err.message,
        message: err.code === 'SPOTIFY_CLIENT_ID_REQUIRED' || err.message === 'SPOTIFY_CLIENT_ID_REQUIRED'
          ? '请先粘贴 Spotify Client ID。'
          : err.message,
        missing,
      }, err && err.code === 'SPOTIFY_CLIENT_ID_REQUIRED' ? 400 : 500);
    }
    return;
  }

  if (pn === '/api/spotify/logout') {
    try {
      sendJSON(res, clearSpotifyToken());
    } catch (err) {
      console.error('[SpotifyLogout]', err);
      sendJSON(res, { provider: 'spotify', ok: false, error: err.message }, 500);
    }
    return;
  }

  if (pn === '/api/spotify/user/playlists') {
    try {
      const limit = Math.max(1, Math.min(500, parseInt(url.searchParams.get('limit') || '300', 10) || 300));
      const offset = Math.max(0, parseInt(url.searchParams.get('offset') || '0', 10) || 0);
      sendJSON(res, await handleSpotifyUserPlaylists({ limit, offset }));
    } catch (err) {
      console.error('[SpotifyUserPlaylists]', err);
      sendJSON(res, { provider: 'spotify', loggedIn: false, error: err.message, playlists: [] }, 500);
    }
    return;
  }

  if (pn === '/api/spotify/song/like/check') {
    try {
      const ids = String(url.searchParams.get('ids') || url.searchParams.get('id') || '')
        .split(',').map(value => value.trim()).filter(Boolean);
      sendJSON(res, await handleSpotifyLibraryCheck('track', ids));
    } catch (err) {
      console.error('[SpotifyLikeCheck]', err);
      sendJSON(res, { provider: 'spotify', liked: {}, error: err.code || err.message, message: err.message }, Number(err.statusCode) || 500);
    }
    return;
  }

  if (pn === '/api/spotify/song/like') {
    try {
      const body = req.method === 'POST' ? await readRequestBody(req) : {};
      const song = body.song || {
        id: body.id || url.searchParams.get('id') || '',
        spotifyId: body.spotifyId || url.searchParams.get('spotifyId') || '',
        spotifyUri: body.spotifyUri || body.uri || url.searchParams.get('uri') || '',
      };
      const liked = String(body.like != null ? body.like : (url.searchParams.get('like') || 'true')) !== 'false';
      sendJSON(res, await handleSpotifyLibrarySet('track', song, liked));
    } catch (err) {
      console.error('[SpotifyLike]', err);
      sendJSON(res, {
        provider: 'spotify',
        success: false,
        error: err.code || err.message,
        message: err.code === 'SPOTIFY_WRITE_SCOPE_REQUIRED'
          ? '请在账号面板重新连接 Spotify，授予资料库写入权限。'
          : err.message,
        missingScopes: err.missingScopes || [],
      }, Number(err.statusCode) || 500);
    }
    return;
  }

  if (pn === '/api/spotify/album/like/check') {
    try {
      const ids = String(url.searchParams.get('ids') || url.searchParams.get('id') || '')
        .split(',').map(value => value.trim()).filter(Boolean);
      sendJSON(res, await handleSpotifyLibraryCheck('album', ids));
    } catch (err) {
      console.error('[SpotifyAlbumLikeCheck]', err);
      sendJSON(res, { provider: 'spotify', liked: {}, error: err.code || err.message, message: err.message }, Number(err.statusCode) || 500);
    }
    return;
  }

  if (pn === '/api/spotify/album/like') {
    try {
      const body = req.method === 'POST' ? await readRequestBody(req) : {};
      const album = body.album || {
        id: body.id || body.albumId || url.searchParams.get('id') || '',
        albumId: body.albumId || '',
        spotifyUri: body.spotifyUri || body.uri || '',
      };
      const liked = String(body.like != null ? body.like : (url.searchParams.get('like') || 'true')) !== 'false';
      sendJSON(res, await handleSpotifyLibrarySet('album', album, liked));
    } catch (err) {
      console.error('[SpotifyAlbumLike]', err);
      sendJSON(res, { provider: 'spotify', success: false, error: err.code || err.message, message: err.message, missingScopes: err.missingScopes || [] }, Number(err.statusCode) || 500);
    }
    return;
  }

  if (pn === '/api/spotify/playlist/add-song') {
    try {
      if (req.method !== 'POST') {
        sendJSON(res, { provider: 'spotify', success: false, error: 'METHOD_NOT_ALLOWED' }, 405);
        return;
      }
      const body = await readRequestBody(req);
      sendJSON(res, await handleSpotifyPlaylistAddSong(body.pid || body.playlistId || '', body.song || body));
    } catch (err) {
      console.error('[SpotifyPlaylistAddSong]', err);
      sendJSON(res, {
        provider: 'spotify',
        success: false,
        error: err.code || err.message,
        message: err.code === 'SPOTIFY_WRITE_SCOPE_REQUIRED'
          ? '请重新连接 Spotify，授予歌单写入权限。'
          : err.message,
        missingScopes: err.missingScopes || [],
      }, Number(err.statusCode) || 500);
    }
    return;
  }

  if (pn === '/api/spotify/playlist/create') {
    try {
      if (req.method !== 'POST') {
        sendJSON(res, { provider: 'spotify', success: false, error: 'METHOD_NOT_ALLOWED' }, 405);
        return;
      }
      const body = await readRequestBody(req);
      sendJSON(res, await handleSpotifyCreatePlaylist(body.name || '', {
        public: body.public === true,
        description: body.description || '',
      }));
    } catch (err) {
      console.error('[SpotifyPlaylistCreate]', err);
      sendJSON(res, { provider: 'spotify', success: false, error: err.code || err.message, message: err.message, missingScopes: err.missingScopes || [] }, Number(err.statusCode) || 500);
    }
    return;
  }

  if (pn === '/api/spotify/playlist/collect') {
    try {
      if (req.method !== 'POST') {
        sendJSON(res, { provider: 'spotify', success: false, error: 'METHOD_NOT_ALLOWED' }, 405);
        return;
      }
      const body = await readRequestBody(req);
      const collected = String(body.collected != null ? body.collected : 'true') !== 'false';
      const result = await handleSpotifyLibrarySet('playlist', {
        id: body.id || body.playlistId || '',
        spotifyUri: body.spotifyUri || body.uri || '',
      }, collected);
      sendJSON(res, Object.assign({ collected, success: true }, result));
    } catch (err) {
      console.error('[SpotifyPlaylistCollect]', err);
      sendJSON(res, { provider: 'spotify', success: false, error: err.code || err.message, message: err.message, missingScopes: err.missingScopes || [] }, Number(err.statusCode) || 500);
    }
    return;
  }

  if (pn === '/api/spotify/playlist/tracks') {
    try {
      const id = url.searchParams.get('id') || url.searchParams.get('playlistId') || '';
      const limit = Math.max(1, Math.min(100, parseInt(url.searchParams.get('limit') || '48', 10) || 48));
      const offset = Math.max(0, parseInt(url.searchParams.get('offset') || '0', 10) || 0);
      sendJSON(res, await handleSpotifyPlaylistTracks(id, { limit, offset, market: url.searchParams.get('market') || '' }));
    } catch (err) {
      console.error('[SpotifyPlaylistTracks]', err);
      sendJSON(res, { provider: 'spotify', error: err.message, tracks: [] }, 500);
    }
    return;
  }

  if (pn === '/api/spotify/album/detail') {
    try {
      const id = url.searchParams.get('id') || url.searchParams.get('albumId') || '';
      const limit = Math.max(1, Math.min(100, parseInt(url.searchParams.get('limit') || '80', 10) || 80));
      sendJSON(res, await handleSpotifyAlbumDetail(id, { limit, market: url.searchParams.get('market') || '' }));
    } catch (err) {
      console.error('[SpotifyAlbumDetail]', err);
      sendJSON(res, { provider: 'spotify', error: err.message, album: null, songs: [] }, 500);
    }
    return;
  }

  if (pn === '/api/spotify/search') {
    try {
      const kw = url.searchParams.get('keywords') || '';
      const limit = Math.max(4, Math.min(20, parseInt(url.searchParams.get('limit') || '10', 10) || 10));
      const offset = Math.max(0, parseInt(url.searchParams.get('offset') || '0', 10) || 0);
      sendJSON(res, await handleSpotifySearch(kw, limit, offset));
    } catch (err) {
      console.error('[SpotifySearch]', err);
      sendJSON(res, { provider: 'spotify', configured: getSpotifyConfig().configured, error: err.message, songs: [] }, 500);
    }
    return;
  }

  if (pn === '/api/spotify/recommendations') {
    try {
      const limit = Math.max(4, Math.min(10, parseInt(url.searchParams.get('limit') || '10', 10) || 10));
      sendJSON(res, await handleSpotifyRecommendations(limit));
    } catch (err) {
      console.error('[SpotifyRecommendations]', err);
      sendJSON(res, { provider: 'spotify', error: err.message, songs: [] }, 500);
    }
    return;
  }

  if (pn === '/api/spotify/song/url') {
    try {
      sendJSON(res, await handleSpotifySongUrl({
        id: url.searchParams.get('id') || '',
        providerSongId: url.searchParams.get('providerSongId') || '',
        spotifyId: url.searchParams.get('spotifyId') || '',
        uri: url.searchParams.get('uri') || '',
      }));
    } catch (err) {
      console.error('[SpotifySongUrl]', err);
      sendJSON(res, { provider: 'spotify', url: '', playable: false, error: err.message }, 500);
    }
    return;
  }

  if (pn === '/api/spotify/lyric') {
    try {
      const id = url.searchParams.get('id') || '';
      sendJSON(res, await handleSpotifyLyric(id));
    } catch (err) {
      console.error('[SpotifyLyric]', err);
      sendJSON(res, { provider: 'spotify', error: err.message, lyric: '', tlyric: '', yrc: '', ytlrc: '' }, 500);
    }
    return;
  }

  if (pn === '/api/apple/status') {
    try {
      // Web axis only: the Developer account axis is retired (see REPORT-DEVELOPER-API-RETIREMENT-AUDIT.md).
    sendJSON(res, await handleAppleAccountStatusWeb());
    } catch (err) {
      console.error('[AppleMusicStatus]', err);
      sendJSON(res, { provider: 'apple', configured: false, loggedIn: false, error: err.message }, 500);
    }
    return;
  }

  // /api/apple/config removed with the Developer account axis: it wrote the Developer credential file
  // (Team ID / Key ID / P8) and returned the Developer status. Nothing reads that file any more - the
  // Apple account IS the web account (media-user-token), written by the login window path.

// /api/apple/oauth/dev-token removed with the Developer account axis: it minted a Developer JWT
// (Team ID / Key ID / P8) and no renderer ever called it.

  // /api/apple/login/token removed with the Developer account axis: it wrote the Developer user-token
  // file and returned the Developer status (JWT + /v1/me/profile). The Apple account IS the web account
  // now, and the web credential is written by the login window / Apple Music 账户设置 (main-process IPC).

  if (pn === '/api/apple/logout') {
    try {
      sendJSON(res, clearAppleToken());
    } catch (err) {
      console.error('[AppleMusicLogout]', err);
      sendJSON(res, { provider: 'apple', ok: false, error: err.message }, 500);
    }
    return;
  }

  if (pn === '/api/apple/user/playlists') {
    try {
      const limit = Math.max(1, Math.min(500, parseInt(url.searchParams.get('limit') || '300', 10) || 300));
      const offset = Math.max(0, parseInt(url.searchParams.get('offset') || '0', 10) || 0);
      sendJSON(res, await handleAppleUserPlaylistsWeb({ limit, offset }));
    } catch (err) {
      console.error('[AppleMusicUserPlaylists]', err);
      sendJSON(res, { provider: 'apple', loggedIn: false, error: err.message, playlists: [] }, 500);
    }
    return;
  }

  // /api/apple/song/like|song/like/check|album/like|album/like/check removed with the Developer account axis:
  // Apple 写入 (红心 / 收藏专辑) 一直靠 Developer 凭据 (JWT + Music-User-Token), 现在整个能力下线。
  // 渲染层保留了置灰的「收藏专辑」入口, 不再发任何请求 (05-playback/06-track-detail-lyrics-actions.js)。

  if (pn === '/api/apple/playlist/tracks') {
    try {
      const id = url.searchParams.get('id') || url.searchParams.get('playlistId') || '';
      // all=1：取整个歌单（逐页收敛）。单页上限 100，只看一页会把 370 首显示成 100 首。
      if (url.searchParams.get('all') === '1') {
        sendJSON(res, await handleApplePlaylistTracksAllWeb(id, { maxTotal: 2000 }));
        return;
      }
      const limit = Math.max(1, Math.min(100, parseInt(url.searchParams.get('limit') || '48', 10) || 48));
      const offset = Math.max(0, parseInt(url.searchParams.get('offset') || '0', 10) || 0);
      sendJSON(res, await handleApplePlaylistTracksWeb(id, { limit, offset }));
    } catch (err) {
      console.error('[AppleMusicPlaylistTracks]', err);
      sendJSON(res, { provider: 'apple', error: err.message, tracks: [] }, 500);
    }
    return;
  }

  // Apple Music 资料库 · 专辑轴（最近添加）。
  // 顺序语义由读取层负责：handler 读完整库后按 dateAdded 新→旧排序，再按 limit/offset 切片。
  // 前端只负责按返回顺序展示，不自己排序（否则分页时每个组件都会各排各的）。
  // 资料库专辑曲目（只含库内已保存曲目）。按 library album id 读取，不使用名称搜索。
  // 资料库艺人：**以 catalog artist ID 为实体唯一键**归组。
  //
  // 为什么不能在端点里按 artistName 分组：同一个艺人在库里会以多种合作串出现
  // （"鸣潮先约电台"、"鸣潮先约电台 & 秧秧"…），按串分组会把同一人拆成多条；
  // 而按 ID 归并会把它们合回一个人。串只作为**展示名来源与解析入口**，不参与身份判定。
  //
  // 解析失败的歌曲（无 catalogId / catalog 查不到）不得丢弃 —— 保留在资料库中，
  // 以原始串单独列出并标记 pending，绝不猜测归属。
  if (pn === '/api/apple/library/artists') {
    try {
      const sync = await syncLibraryIndex({});
      const songs = readLibrarySongs() || [];
      const albums = readLibraryAlbums() || [];

      // 每首歌的 catalogId（解析入口）与专辑名（作品归属）
      const songInfo = songs.map(function (song) {
        return {
          credit: String(song.artist || '').trim(),
          catalogId: String(song.catalogId || '').trim(),
          albumName: String(song.albumName || '').trim(),
        };
      });
      // 每首歌只解析一次：按去重 catalogId 收集
      const uniqueCatalogIds = [];
      songInfo.forEach(function (x) {
        if (x.catalogId && uniqueCatalogIds.indexOf(x.catalogId) < 0) uniqueCatalogIds.push(x.catalogId);
      });
      const payload = uniqueCatalogIds.map(function (cid) {
        return { credit: cid, catalogSongId: cid };   // credit 此处只作回传键，不参与归组
      });
      const resolved = await resolveLibraryArtists(payload);
      const byCatalogSong = Object.create(null);
      (resolved.groups || []).forEach(function (x) { byCatalogSong[x.credit] = x; });

      // 专辑轴：专辑名 -> { cover, artist, dateAdded, trackCount }
      const albumByName = Object.create(null);
      albums.forEach(function (a) {
        if (!a) return;
        const nm = String(a.name || '').trim();
        if (!nm || albumByName[nm]) return;
        albumByName[nm] = { cover: a.cover || '', artist: String(a.artist || '').trim(), releaseDate: a.releaseDate || '' };
      });

      const byArtistId = Object.create(null);
      const unresolved = Object.create(null);
      function ensureArtist(id) {
        if (!byArtistId[id]) {
          byArtistId[id] = { artistId: id, displayName: '', credits: [], songKeys: Object.create(null), albums: Object.create(null) };
        }
        return byArtistId[id];
      }
      function ensureUnresolved(credit) {
        if (!unresolved[credit]) unresolved[credit] = { credit: credit, songCount: 0, albums: Object.create(null) };
        return unresolved[credit];
      }

      songInfo.forEach(function (x) {
        const r = x.catalogId ? byCatalogSong[x.catalogId] : null;
        const ids = (r && Array.isArray(r.artistIds)) ? r.artistIds : [];
        if (!ids.length) {
          // 解析失败 / 无 catalogId：如实保留，标记待解析
          const u = ensureUnresolved(x.credit || '(未知艺人)');
          u.songCount += 1;
          if (x.albumName) u.albums[x.albumName] = true;
          return;
        }
        ids.forEach(function (aid) {
          const a = ensureArtist(aid);
          if (x.credit && a.credits.indexOf(x.credit) < 0) a.credits.push(x.credit);
          a.songKeys[x.catalogId || ('lib:' + x.credit + ':' + x.albumName)] = true;
          if (x.albumName) a.albums[x.albumName] = true;
        });
      });

      // 国内源头像查询：只读缓存，不联网
      const cnAvatarOf = function (aid) {
        try { return typeof getNeteaseAvatar === 'function' ? (getNeteaseAvatar(aid) || '') : ''; } catch (_) { return ''; }
      };
      const artists = Object.keys(byArtistId).map(function (aid) {
        const a = byArtistId[aid];
        // 名称优先级：catalog 的 name → 该艺人出现过的串（取最短的，最接近原名）→ 未解析
        const detail = typeof getArtistDetail === 'function' ? getArtistDetail(aid) : null;
        const catalogName = detail && detail.name ? String(detail.name).trim() : '';
        let fallback = '';
        a.credits.slice().sort(function (x, y) { return x.length - y.length; }).some(function (c) { fallback = c; return true; });
        const albumNames = Object.keys(a.albums);
        return {
          artistId: aid,
          name: catalogName || fallback || '(未解析艺人)',
          bucket: artistBucket(catalogName || fallback || ''),
          nameSource: catalogName ? 'catalog' : (fallback ? 'credit' : 'none'),
          // 头像优先级：Apple 的高置信判据 > 国内源头像 > 首字母占位。
          // 国内源头像是**艺人头像**（不是作品封面），所以不违反"不用专辑封面冒充"的规则。
          image: (detail && detail.image) || cnAvatarOf(aid),
          imageRule: (detail && detail.image) ? (detail.imageRule || '') : (cnAvatarOf(aid) ? 'netease-avatar' : ''),
          hasImage: !!((detail && detail.hasImage) || cnAvatarOf(aid)),
          status: (detail && detail.status) || 'missing',
          genres: (detail && Array.isArray(detail.genres)) ? detail.genres : [],
          credits: a.credits.slice(0, 4),
          collab: a.credits.length > 1,
          songCount: Object.keys(a.songKeys).length,
          albumCount: albumNames.length,
          albums: albumNames,
        };
      });
      // 排序：A–Z（中文按拼音），数字与特殊符号开头的归到"其他"并垫底。
      // 分类用 Unicode 属性判断，避免自造字符表。
      function artistBucket(name) {
        const s2 = String(name || '').trim();
        if (!s2) return 2;                       // 空名也归"其他"
        if (/^[0-9]/.test(s2)) return 1;         // 数字开头
        if (/^[\p{L}]/u.test(s2)) return 0;      // 字母（含中日韩汉字）开头 -> A–Z
        return 1;                                 // 其余（符号、表情、带圈数字等）
      }
      // 中文用拼音排序：'zh' 区域设置会让汉字按拼音比较，而不是按码点。
      const nameCollator = new Intl.Collator(['zh-Hans-CN', 'en'], { numeric: true, sensitivity: 'base' });
      artists.sort(function (a, b) {
        const ba = artistBucket(a.name);
        const bb = artistBucket(b.name);
        if (ba !== bb) return ba - bb;           // 先按分组，其他永远在最后
        const byName = nameCollator.compare(String(a.name || ''), String(b.name || ''));
        if (byName !== 0) return byName;
        // 同名时用别的字段保证稳定顺序
        if (b.albumCount !== a.albumCount) return b.albumCount - a.albumCount;
        return String(a.artistId || '').localeCompare(String(b.artistId || ''));
      });

      // 待解析项：保留但不冒充艺人身份
      const pendingList = Object.keys(unresolved).map(function (credit) {
        const u = unresolved[credit];
        return { credit: credit, songCount: u.songCount, albumCount: Object.keys(u.albums).length };
      });

      // 后台预热国内源（简介 + 头像），只对仍缺头像且没解析过的艺人发起。
      // **不阻塞本次返回** —— 列表先出，头像下次进页面就有了。
      try {
        if (typeof warmNetease === 'function') {
          // 首次可能有两三百位缺头像 —— 一次全量预热会给国内源造成不必要的压力，
          // 也会让这些请求挤在一起。改为每轮只推进一批（首次几十秒内补齐大部分，
          // 剩余的在后续进入时继续），已解析过的会命中缓存不再请求。
          const WARM_PER_REQUEST = 40;
          const need = artists.filter(function (a) { return !a.hasImage; })
            .slice(0, WARM_PER_REQUEST)
            .map(function (a) { return { artistId: a.artistId, name: a.name }; });
          if (need.length) warmNetease(need, { concurrency: 3 }).catch(function () { });
        }
      } catch (_) { }

      sendJSON(res, {
        ok: true,
        artists: artists,
        total: artists.length,
        withImage: artists.filter(function (a) { return a.hasImage; }).length,
        pendingSongs: pendingList.reduce(function (n, x) { return n + x.songCount; }, 0),
        pendingArtists: pendingList,
        fromCache: !!sync.fromCache,
        indexSongs: songs.length,
        indexAlbums: albums.length,
        distinctCatalogIds: uniqueCatalogIds.length,
        resolveStats: resolved.stats,
        artistCache: resolved.cache,
      });
    } catch (err) {
      console.error('[AppleMusicLibraryArtists]', err);
      sendJSON(res, { ok: false, error: err.message, artists: [] }, 500);
    }
    return;
  }

  // 艺人详情：只展示**本地资料库中与该艺人关联**的作品（不展示 catalog 全量作品）。
  // 按发行归组，发行类型按本地名称后缀判定 Single / EP / 其他（不猜）。
  if (pn === '/api/apple/library/artist/detail') {
    try {
      const artistId = String(url.searchParams.get('id') || '').trim();
      if (!artistId) { sendJSON(res, { ok: false, error: 'MISSING_ARTIST_ID', albums: [] }, 400); return; }
      const sync = await syncLibraryIndex({});
      const songs = readLibrarySongs() || [];
      const albums = readLibraryAlbums() || [];
      const albumByName = Object.create(null);
      albums.forEach(function (a) {
        if (!a) return;
        const nm = String(a.name || '').trim();
        if (!nm || albumByName[nm]) return;
        albumByName[nm] = a;
      });
      const catalogIds = [];
      songs.forEach(function (x) {
        const cid = String(x.catalogId || '').trim();
        if (cid && catalogIds.indexOf(cid) < 0) catalogIds.push(cid);
      });
      const resolved = await resolveLibraryArtists(catalogIds.map(function (cid) {
        return { credit: cid, catalogSongId: cid };
      }));
      const byCatalogSong = Object.create(null);
      (resolved.groups || []).forEach(function (x) { byCatalogSong[x.credit] = x; });

      // 该艺人关联的歌曲（本地资料库范围内）
      const mine = songs.filter(function (x) {
        const cid = String(x.catalogId || '').trim();
        if (!cid) return false;
        const r = byCatalogSong[cid];
        return !!(r && Array.isArray(r.artistIds) && r.artistIds.indexOf(artistId) >= 0);
      });

      // 按发行归组
      const byAlbum = Object.create(null);
      const order = [];
      let untitled = 0;
      mine.forEach(function (x) {
        let nm = String(x.albumName || '').trim();
        if (!nm) { untitled += 1; nm = ''; }
        const key = nm || ('__untitled__' + untitled);
        if (!byAlbum[key]) {
          byAlbum[key] = { name: nm, songs: [] };
          order.push(key);
        }
        byAlbum[key].songs.push({
          name: x.name || '',
          artist: x.artist || '',
          duration: x.duration || 0,
          trackNumber: x.trackNumber || 0,
          librarySongId: x.librarySongId || '',
          catalogId: x.catalogId || '',
        });
      });

      // 发行分类：只能靠本地专辑名后缀判定，且只区分 Single / EP。
      // 其余一律是"专辑"。**不再单列 LP 再落到 unknown** —— 实测库里 549 张专辑
      // 没有一张带 " - LP" 后缀，那条规则永远不会命中，只会让"专辑"被拆成两个分区。
      // 也不按曲目数推断：只有一首歌不等于 Single。
      function classifyRelease(name) {
        const nm = String(name || '');
        if (/\s-\sSingle\s*$/i.test(nm)) return 'single';
        if (/\s-\sEP\s*$/i.test(nm)) return 'ep';
        return 'album';
      }

      const releases = order.map(function (key) {
        const g = byAlbum[key];
        const meta = g.name ? albumByName[g.name] : null;
        const type = classifyRelease(g.name);
        return {
          name: g.name || '未命名发行',
          type: type,
          cover: (meta && meta.cover) || '',
          releaseDate: (meta && meta.releaseDate) || '',
          // 字段名以后端映射为准：索引里是 libraryAlbumId；web-api 的映射用 libraryId/id。
          // 三个都看，避免因映射来源不同而丢掉跳转入口。
          libraryAlbumId: (meta && (meta.libraryAlbumId || meta.libraryId || meta.id)) || '',
          songCount: g.songs.length,
          songs: g.songs,
        };
      });
      // 分区打包：专辑 / Single / EP。unknown 保留为空数组，
      // 维持既有响应形状（旧调用方不必改），不再产生条目。
      const sections = {
        album: releases.filter(function (r) { return r.type === 'album'; }),
        single: releases.filter(function (r) { return r.type === 'single'; }),
        ep: releases.filter(function (r) { return r.type === 'ep'; }),
        unknown: [],
      };

      const detail = typeof getArtistDetail === 'function' ? getArtistDetail(artistId) : null;
      // 简介（Wikipedia）：**不阻塞**详情返回。
      // 该源在部分网络下不可达（实测本机 zh/en 均超时），绝不能因此让详情页变慢或失败 ——
      // 这里只是启动解析，本次响应带上**已有缓存**；下一次进入会拿到结果。
      // 用**原始记录**判断是否已解析过：wikiPayload() 会把非 ok 也返回 null，
      // 用它判断会导致"已确认失败"的艺人每次进详情都重复请求。
      const rawWiki = typeof getArtistWiki === 'function' ? getArtistWiki(artistId) : null;
      const cachedWiki = wikiPayload(rawWiki);
      if (!rawWiki && detail && detail.name && typeof resolveArtistWikiAsync === 'function') {
        try { resolveArtistWikiAsync(artistId, detail.name); } catch (_) { }
      }
      // 头像与列表保持同一优先级：Apple 高置信判据 > 国内源头像 > 首字母占位
      const cnAvatar = (typeof getNeteaseAvatar === 'function') ? (getNeteaseAvatar(artistId) || '') : '';
      sendJSON(res, {
        ok: true,
        artistId: artistId,
        wiki: cachedWiki,
        wikiLang: wikiLangOf(rawWiki),
        name: (detail && detail.name) || '',
        genres: (detail && Array.isArray(detail.genres)) ? detail.genres : [],
        image: (detail && detail.image) || cnAvatar,
        imageRule: (detail && detail.image) ? (detail.imageRule || '') : (cnAvatar ? 'netease-avatar' : ''),
        hasImage: !!((detail && detail.hasImage) || cnAvatar),
        status: (detail && detail.status) || 'missing',
        songTotal: mine.length,
        releaseTotal: releases.length,
        sections: sections,
        fromCache: !!sync.fromCache,
        resolveStats: resolved.stats,
      });
    } catch (err) {
      console.error('[AppleMusicLibraryArtistDetail]', err);
      sendJSON(res, { ok: false, error: err.message, sections: { album: [], single: [], ep: [], unknown: [] } }, 500);
    }
    return;
  }

  // 艺人简介（Wikipedia）：独立端点，供详情页稍后补齐或重试。
  // 不编造：拿不到就返回 ok:true, wiki:null（前端不显示该区块）。
  // ---- Apple 艺人页长简介：抓公开页面 JSON-LD（schema:music-group.description）----
  // 无头浏览器不必要：页面 SSR 里就带完整文案。内存 + 磁盘双缓存，24h 过期。
  const __webBioCache = new Map();
  const __WEB_BIO_TTL = 24 * 3600 * 1000;
  const __WEB_BIO_FILE = path.join(__dirname, 'data', 'apple-artist-web-bio.json');
  let __webBioLoaded = false;
  function __loadWebBioCache() {
    if (__webBioLoaded) return;
    __webBioLoaded = true;
    try {
      fs.mkdirSync(path.dirname(__WEB_BIO_FILE), { recursive: true });
      if (fs.existsSync(__WEB_BIO_FILE)) {
        const raw = JSON.parse(fs.readFileSync(__WEB_BIO_FILE, 'utf8'));
        Object.keys(raw || {}).forEach((k) => { if (raw[k] && raw[k].at) __webBioCache.set(k, raw[k]); });
      }
    } catch (_) {}
  }
  function __saveWebBioCache() {
    try {
      const obj = {};
      __webBioCache.forEach((v, k) => { obj[k] = v; });
      fs.writeFileSync(__WEB_BIO_FILE, JSON.stringify(obj), 'utf8');
    } catch (_) {}
  }
  function __stripTags(s) {
    return String(s || '').replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, ' ').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&').replace(/[ \t]+/g, ' ').trim();
  }
  async function __fetchAppleWebBio(artistUrl, artistId, name) {
    let u = String(artistUrl || '').trim();
    if (!u && artistId) u = 'https://music.apple.com/cn/artist/x/' + encodeURIComponent(artistId);
    if (!u) return null;
    // 统一走 cn 店面（中文简介），保留 artist 段与 id
    u = u.replace(/https?:\/\/music\.apple\.com\/([a-z]{2})\/artist\//i, 'https://music.apple.com/cn/artist/');
    const key = artistId || u;
    __loadWebBioCache();
    const hit = __webBioCache.get(key);
    if (hit && Date.now() - hit.at < __WEB_BIO_TTL) return hit.bio;
    try {
      const res = await fetch(u, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36',
          'Accept-Language': 'zh-CN,zh;q=0.9',
        },
      });
      if (!res.ok) return null;
      const html = await res.text();
      let text = '';
      const m = html.match(/<script[^>]+id=["']?schema:music-group["']?[^>]*>([\s\S]*?)<\/script>/i);
      if (m) {
        try {
          const j = JSON.parse(m[1]);
          text = String(j.description || '').trim();
        } catch (_) {}
      }
      if (!text) {
        const m2 = html.match(/"description"\s*:\s*"((?:[^"\\]|\\.){80,})"/);
        if (m2) { try { text = JSON.parse('"' + m2[1] + '"'); } catch (_) {} }
      }
      text = __stripTags(text);
      if (!text) { __webBioCache.set(key, { at: Date.now(), bio: null }); __saveWebBioCache(); return null; }
      const bio = { text: text, url: u, artistId: artistId || '', name: name || '' };
      __webBioCache.set(key, { at: Date.now(), bio: bio });
      __saveWebBioCache();
      return bio;
    } catch (_) { return null; }
  }
  if (pn === '/api/apple/artist/web-bio') {
    try {
      const artistId = String(url.searchParams.get('id') || '').trim();
      const name = String(url.searchParams.get('name') || '').trim();
      const artistUrl = String(url.searchParams.get('url') || '').trim();
      const bio = await __fetchAppleWebBio(artistUrl, artistId, name);
      sendJSON(res, { ok: true, bio: bio || null });
    } catch (err) {
      sendJSON(res, { ok: false, error: 'WEB_BIO_FAILED', message: err.message, bio: null });
    }
    return;
  }
  // ---- Apple 官方艺人简介（catalog artist + extend=editorialNotes）----
  const __artistBioCache = new Map();
  function __stripHtml(s) {
    return String(s || '').replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&').replace(/\s+/g, ' ').trim();
  }
  if (pn === '/api/apple/artist/bio') {
    try {
      const name = String(url.searchParams.get('name') || '').trim();
      if (!name) { sendJSON(res, { ok: false, error: 'MISSING_NAME', bio: null }); return; }
      const cached = __artistBioCache.get(name);
      if (cached && Date.now() - cached.at < 24 * 3600 * 1000) { sendJSON(res, cached.data); return; }
      let artistId = '';
      let artistUrl = '';
      const norm = (v) => String(v || '').toLowerCase().replace(/[^0-9a-z\u4e00-\u9fa5]+/g, '');
      const want = norm(name);
      let best = null;
      for (const sfSearch of ['cn', 'us']) {
        try {
          const sp = await appleWebApi.getCatalog(sfSearch, '/search', { term: name, types: 'artists', limit: 8 });
          const items = (((sp && sp.json && sp.json.results) || {}).artists || {}).data || [];
          items.forEach((it) => {
            const at = it.attributes || {};
            const n = norm(at.name);
            const score = (n === want ? 2 : (n.indexOf(want) >= 0 || want.indexOf(n) >= 0 ? 1 : 0)) + (sfSearch === 'cn' ? 0.5 : 0);
            if (score > 0 && (!best || score > best.score)) best = { score, id: it.id, at };
          });
        } catch (_) {}
        if (best && best.score >= 2) break;
      }
      if (best) { artistId = best.id; artistUrl = String(best.at.url || ''); }
      let bioText = '';
      let bioSf = '';
      if (artistId) {
        for (const sf of ['cn', 'hk', 'tw', 'us']) {
          let page = null;
          try { page = await appleWebApi.getCatalog(sf, '/artists/' + encodeURIComponent(artistId), { extend: 'editorialNotes' }); } catch (_) { continue; }
          const entry = ((page && page.json && page.json.data) || [])[0] || null;
          if (!entry) continue;
          const attrs = entry.attributes || {};
          const notes = attrs.editorialNotes || {};
          const text = __stripHtml(notes.standard || notes.short || attrs.description || '');
          if (!text) continue;
          if (!bioText || text.length > bioText.length) { bioText = text; bioSf = sf; }
          if (/[\u4e00-\u9fa5]/.test(text.slice(0, 60))) break;
        }
      }
      const data = { ok: true, artistId: artistId, artistUrl: artistUrl, bio: bioText ? { text: bioText, storefront: bioSf, artistId: artistId, url: artistUrl } : null };
      __artistBioCache.set(name, { at: Date.now(), data });
      sendJSON(res, data);
    } catch (err) {
      sendJSON(res, { ok: false, error: 'ARTIST_BIO_FAILED', message: err.message, bio: null });
    }
    return;
  }
  if (pn === '/api/apple/library/artist/wiki') {
    try {
      const artistId = String(url.searchParams.get('id') || '').trim();
      const name = String(url.searchParams.get('name') || '').trim();
      if (!artistId) { sendJSON(res, { ok: false, error: 'MISSING_ARTIST_ID', wiki: null }, 400); return; }
      let rec = typeof getArtistWiki === 'function' ? getArtistWiki(artistId) : null;
      if (!rec && name && typeof resolveArtistWiki === 'function') {
        rec = await resolveArtistWiki(artistId, name);
      }
      sendJSON(res, { ok: true, artistId: artistId, wiki: wikiPayload(rec),
        diag: (typeof getWikiDiag === 'function' ? getWikiDiag() : null) });
    } catch (err) {
      console.error('[AppleMusicArtistWiki]', err);
      sendJSON(res, { ok: false, error: err.message, wiki: null }, 500);
    }
    return;
  }

  // 资料库专辑墙：读**本地索引**，不再每次打开就扫 Apple。
  // 命中缓存且 Apple 无变化时只做一次轻量探测（2 个请求）；有变化才全量对账并重新渲染。
  if (pn === '/api/apple/library/index') {
    try {
      const sync = await syncLibraryIndex({});
      // 顺序：dateAdded 新→旧。缓存按 API 页顺序存放，这里按日期显式排序，
      // 保证"最近添加"区块与专辑墙的顺序与 Apple 一致（缺失日期者沉底、保持相对顺序）。
      const albums = readLibraryAlbums().slice().sort(function (a, b) {
        const ta = a && a.dateAdded ? Date.parse(a.dateAdded) : NaN;
        const tb = b && b.dateAdded ? Date.parse(b.dateAdded) : NaN;
        const va = isFinite(ta) ? ta : null;
        const vb = isFinite(tb) ? tb : null;
        if (va === null && vb === null) return 0;
        if (va === null) return 1;
        if (vb === null) return -1;
        return vb - va;
      });
      sendJSON(res, {
        ok: sync.ok !== false,
        fromCache: !!sync.fromCache,
        probed: !!sync.probed,
        changed: !!sync.changed,
        probeFailed: !!sync.probeFailed,
        ageMs: typeof sync.ageMs === 'number' ? sync.ageMs : null,
        error: sync.error || '',
        index: libraryIndexState(),
        albums: albums.map(function (a) {
          return { provider: 'apple', id: a.libraryAlbumId, libraryId: a.libraryAlbumId, albumId: a.libraryAlbumId,
            name: a.name, artist: a.artist, cover: a.cover, releaseDate: a.releaseDate,
            trackCount: a.appleTrackCount, dateAdded: a.dateAdded, genreNames: a.genre ? [a.genre] : [] };
        })
      });
    } catch (err) {
      console.error('[AppleMusicLibraryIndexAlbums]', err);
      sendJSON(res, { ok: false, error: err.message, albums: [] }, 500);
    }
    return;
  }

  // 资料库索引：同步（轻量探测 + 按需全量对账）并返回本地索引状态。
  // force=1 强制全量；否则冷却期内直接返回缓存。
  if (pn === '/api/apple/library/songs') {
    try {
      const force = url.searchParams.get('force') === '1';
      const sync = await syncLibraryIndex({ force: force });
      const songs = readLibrarySongs();
      sendJSON(res, {
        ok: sync.ok !== false,
        fromCache: !!sync.fromCache, probed: !!sync.probed, changed: !!sync.changed,
        probeFailed: !!sync.probeFailed, ageMs: typeof sync.ageMs === 'number' ? sync.ageMs : null,
        error: sync.error || '', raw: sync.raw || null, meta: sync.meta || null,
        index: libraryIndexState(),
        songs: songs.map(function (r) {
          return { id: r.librarySongId, name: r.name, artist: r.artist, albumName: r.albumName,
            trackNumber: r.trackNumber, discNumber: r.discNumber, duration: r.duration,
            catalogId: r.catalogId, hasPlayParams: r.hasPlayParams };
        })
      });
    } catch (err) {
      console.error('[AppleMusicLibraryIndex]', err);
      sendJSON(res, { ok: false, error: err.message }, 500);
    }
    return;
  }
  // 专辑文案（简介/版权）：只回文案，不回任何曲目。
  // Apple 动态专辑封面（Motion Artwork）。
  // 关键实测结论（决定了实现方式）：
  //   1) **必须带 extend=editorialVideo**，否则 attributes 里根本没有 editorialVideo（实测不加=false，加=true）。
  //   2) 四个变体：motionDetailSquare / motionDetailTall / motionSquareVideo1x1 / motionTallVideo3x4。
  //      每个都有 previewFrame（bgColor/textColor1..4/预览帧图）+ video。
  //   3) video 是 **HLS .m3u8**，但抽样 9 张有动态封面的专辑**全部**是「单 mp4 + EXT-X-BYTERANGE」形态：
  //      所有分片都是同一个 .mp4 的字节范围。所以可以把该 mp4 直接当 <video> 源（实测 Electron/Chromium
  //      直连可播：768x768、30 秒），**不需要 HLS 库**。
  //   4) 资源无防盗链（mvod.itunes.apple.com 直连 200/206，Accept-Ranges: bytes）。
  const APPLE_MOTION_TTL_MS = 6 * 60 * 60 * 1000;

  // 动态封面**强制要求 Apple Web token**。
  // 实测：/v1/catalog/* 目前匿名也返回 editorialVideo（匿名 4 变体 == 带 token 4 变体），
  // 所以 token 不是"今天能不能拿到"的必要条件。但**必须显式校验**：
  //   getBearer() 失败时返回空串，请求会静默发出；将来 Apple 一旦收紧，
  //   我们会把"没有 token"误判成"这张专辑没有动态封面" —— 与之前
  //   appleWebApi is not defined 被 catch 吞掉是同一类静默失败。
  // 所以这里先取 token，拿不到就原样上报，绝不谎报"无动态封面"。
  async function appleWebTokenState() {
    try {
      // 复用 apple-music-web-api 自己的 getBearer（它内部就是委托给 web-lyrics 的），
      // 不再在这里引用另一个模块的变量 —— 上一次就是这么写出了一个未定义引用。
      if (!appleWebApi || typeof appleWebApi.getBearer !== 'function') {
        return { hasToken: false, reason: 'BEARER_SOURCE_UNAVAILABLE' };
      }
      const token = await appleWebApi.getBearer();
      const t = String(token == null ? '' : token).trim();
      return { hasToken: !!t, length: t.length, reason: t ? '' : 'NO_BEARER' };
    } catch (err) {
      return { hasToken: false, reason: 'BEARER_ERROR:' + String((err && err.message) || err).slice(0, 80) };
    }
  }

  async function resolveAppleMotionArtwork(catalogId) {
    if (!catalogId) return null;
    const key = String(catalogId);
    const hit = appleMotionCache.get(key);
    if (hit && Date.now() - hit.at < APPLE_MOTION_TTL_MS) return hit.value;
    let out = null;
    try {
      // 强制 token 门禁：没有 Web token 就不发请求、也不缓存成"无动态封面"
      const tok = await appleWebTokenState();
      if (!tok.hasToken) {
        return { __authFailed: true, reason: tok.reason };
      }
      const page = await appleWebApi.getCatalog('us', '/albums/' + encodeURIComponent(key), { extend: 'editorialVideo' });
      if (page && page.ok) {
        const attrs = (((page.json.data || [])[0] || {}).attributes) || {};
        const ev = attrs.editorialVideo || {};
        // 详情页是正方形，优先正方形变体
        const pick = ev.motionDetailSquare || ev.motionSquareVideo1x1 || ev.motionDetailTall || ev.motionTallVideo3x4 || null;
        const hls = pick && typeof pick.video === 'string' ? pick.video : '';
        if (hls) {
          // HLS -> 取媒体变体 -> 若所有分片是同一个 mp4，就直接用那个 mp4
          let file = '';
          try {
            const mres = await fetchWithTimeout(hls, { headers: { 'User-Agent': UA } }, 9000);
            const master = mres.ok ? await mres.text() : '';
            const ml = String(master).split('\n');
            const uri = ml.find(function (l, i) { return i > 0 && /^#EXT-X-STREAM-INF/i.test(ml[i - 1]) && l && l.charAt(0) !== '#'; });
            if (uri) {
              const vUrl = new URL(uri.trim(), hls).href;
              const vres = await fetchWithTimeout(vUrl, { headers: { 'User-Agent': UA } }, 9000);
              const vl = vres.ok ? (await vres.text()).split('\n') : [];
              const segs = Array.from(new Set(vl.filter(function (l) { return l && l.charAt(0) !== '#'; }).map(function (l) { return l.trim(); })));
              if (segs.length === 1 && /\.mp4$/i.test(segs[0])) file = new URL(segs[0], vUrl).href;
            }
          } catch (_) { file = ''; }
          const frame = (pick && pick.previewFrame) || {};
          const poster = String(frame.url || '').replace(/\{w\}/g, '600').replace(/\{h\}/g, '600');
          out = {
            catalogId: key,
            // 优先单 mp4（可直接播）；否则退回 m3u8（前端会降级到静态封面）
            videoUrl: file || hls,
            isDirectFile: !!file,
            hlsUrl: hls,
            poster: poster,
            bgColor: String(frame.bgColor || ''),
            textColor1: String(frame.textColor1 || ''),
            width: Number(frame.width) || 0,
            motionKind: ev.motionDetailSquare ? 'motionDetailSquare' : 'motionSquareVideo1x1',
          };
        }
      }
    } catch (_) { out = null; }
    // 没拿到也缓存（负缓存），避免每开一次专辑就打一次目录
    appleMotionCache.set(key, { at: Date.now(), value: out });
    return out;
  }

  // ---- 可选翻译：MyMemory（免费、无 key），按句分块 + 24h 缓存 ----
  const __trCache = new Map();
  function __trSplit(text, size) {
    const out = [];
    let cur = '';
    String(text || '').split(/(?<=[.!?。！？])\s*/).forEach((s) => {
      if (!s) return;
      if ((cur + s).length > size && cur) { out.push(cur); cur = ''; }
      cur += s;
    });
    if (cur) out.push(cur);
    return out.length ? out : [String(text || '')];
  }
  if (pn === '/api/meta/translate') {
    try {
      const text = String(url.searchParams.get('text') || '').slice(0, 4000);
      const to = String(url.searchParams.get('to') || 'zh-CN');
      if (!text.trim()) { sendJSON(res, { ok: false, error: 'EMPTY' }); return; }
      const cacheKey = to + '|' + text;
      const hit = __trCache.get(cacheKey);
      if (hit && Date.now() - hit.at < 24 * 3600 * 1000) { sendJSON(res, hit.data); return; }
      const parts = __trSplit(text, 420);
      const out = [];
      for (const p of parts) {
        try {
          const r = await fetch('https://api.mymemory.translated.net/get?q=' + encodeURIComponent(p) + '&langpair=en|' + encodeURIComponent(to));
          const j = await r.json();
          out.push(String((j.responseData && j.responseData.translatedText) || ''));
        } catch (e) {
          out.push('');
        }
        await new Promise((r) => setTimeout(r, 220));
      }
      const data = { ok: true, text: out.filter(Boolean).join('\n'), chunks: parts.length };
      __trCache.set(cacheKey, { at: Date.now(), data });
      sendJSON(res, data);
    } catch (err) {
      sendJSON(res, { ok: false, error: 'TRANSLATE_FAILED', message: err.message });
    }
    return;
  }
  // ---- TheAudioDB 简介（免费 key 123；无 lookup 权限，只走 searchalbum）----
  const __tadbCache = new Map();
  function __normAlbum(s) {
    return String(s || '').toLowerCase().replace(/[（(][^）)]*[）)]/g, ' ').replace(/[^0-9a-z\u4e00-\u9fa5]+/g, '');
  }
  // 宽松键：只去括号、去首尾空白，保留 ÷ 这类符号（否则 ÷ 会被归一成空串）
  function __albumKey(s) {
    return String(s || '').toLowerCase().replace(/[（(][^）)]*[）)]/g, ' ').replace(/\s+/g, ' ').trim();
  }
  function __albumNameOk(rowName, wantName) {
    var a = __albumKey(rowName), b = __albumKey(wantName);
    if (!a || !b) return false;
    if (a === b) return true;
    if (b.length >= 2 && (a.indexOf(b) >= 0 || b.indexOf(a) >= 0)) return true;
    return false;
  }
  async function __tadbSearch(artist, album, year) {
    const key = __normAlbum(artist) + '|' + __normAlbum(album) + '|' + String(year || '');
    const hit = __tadbCache.get(key);
    if (hit && Date.now() - hit.at < 24 * 3600 * 1000) return hit.data;
    const pick = (arr) => {
      let best = null;
      (arr || []).forEach((a) => {
        if (!__albumNameOk(a.strAlbum, album)) return;
        let score = 2;
        if (artist && __normAlbum(a.strArtist) && __normAlbum(a.strArtist).indexOf(__normAlbum(artist)) >= 0) score += 1;
        if (year && String(a.intYearReleased || '') === String(year)) score += 1;
        if (!best || score > best.score) best = { score: score, row: a };
      });
      return best ? best.row : null;   // 不再回退到「第一张」
    };
    let albumRow = null;
    try {
      if (artist) {
        const r1 = await fetch('https://www.theaudiodb.com/api/v1/json/123/searchalbum.php?s=' + encodeURIComponent(artist) + '&a=' + encodeURIComponent(album));
        const j1 = await r1.json();
        albumRow = pick(j1 && j1.album);
      }
      if (!albumRow && artist) {
        const r2 = await fetch('https://www.theaudiodb.com/api/v1/json/123/searchalbum.php?s=' + encodeURIComponent(artist));
        const j2 = await r2.json();
        albumRow = pick(j2 && j2.album);
      }
    } catch (e) {
      const err = { ok: false, error: 'TADB_FAILED', message: e.message };
      return err;
    }
    const data = albumRow ? {
      ok: true,
      match: {
        title: albumRow.strAlbum || '',
        artist: albumRow.strArtist || '',
        year: albumRow.intYearReleased || '',
        genre: albumRow.strGenre || '',
        style: albumRow.strStyle || '',
        description: String(albumRow.strDescriptionCN || albumRow.strDescription || '').trim(),
        descriptionLang: albumRow.strDescriptionCN ? 'zh' : (albumRow.strDescription ? 'en' : ''),
        thumb: albumRow.strAlbumThumbHQ || albumRow.strAlbumThumb || '',
      },
    } : { ok: true, match: null };
    __tadbCache.set(key, { at: Date.now(), data });
    return data;
  }
  if (pn === '/api/meta/audiodb') {
    try {
      const artist = String(url.searchParams.get('artist') || '').trim();
      const album = String(url.searchParams.get('album') || '').trim();
      const year = String(url.searchParams.get('year') || '').trim();
      if (!album) { sendJSON(res, { ok: false, error: 'MISSING_ALBUM' }); return; }
      sendJSON(res, await __tadbSearch(artist, album, year));
    } catch (err) {
      sendJSON(res, { ok: false, error: 'TADB_FAILED', message: err.message });
    }
    return;
  }
  // ---- MusicBrainz 元数据骨架（无密钥）----
  // 用于校正曲目数 / 时长，并提供 MBID。1 req/s 限速 + 24h 内存缓存。
  const __mbCache = new Map();
  let __mbLastCall = 0;
  async function __mbFetch(url) {
    const wait = Math.max(0, 1100 - (Date.now() - __mbLastCall));
    if (wait) await new Promise((r) => setTimeout(r, wait));
    __mbLastCall = Date.now();
    const res = await fetch(url, {
      headers: { 'User-Agent': 'MineRadio/2.3.0 (https://github.com/FHJI-lgtm)' },
    });
    if (!res.ok) throw new Error('MB_HTTP_' + res.status);
    return res.json();
  }
  function __mbNorm(s) {
    return String(s || '').toLowerCase().replace(/[（(][^）)]*[）)]/g, ' ').replace(/[^0-9a-z\u4e00-\u9fa5]+/g, '');
  }
  if (pn === '/api/meta/musicbrainz') {
    try {
      const artist = String(url.searchParams.get('artist') || '').trim();
      const album = String(url.searchParams.get('album') || '').trim();
      if (!album) { sendJSON(res, { ok: false, error: 'MISSING_ALBUM' }); return; }
      const key = __mbNorm(artist) + '|' + __mbNorm(album);
      const cached = __mbCache.get(key);
      if (cached && Date.now() - cached.at < 24 * 3600 * 1000) { sendJSON(res, cached.data); return; }
      const q = 'release:"' + album.replace(/"/g, '') + '"' + (artist ? ' AND artist:"' + artist.replace(/"/g, '') + '"' : '');
      const search = await __mbFetch('https://musicbrainz.org/ws/2/release/?query=' + encodeURIComponent(q) + '&fmt=json&limit=5');
      const releases = (search && search.releases) || [];
      const wantA = __mbNorm(artist);
      let best = null;
      releases.forEach((r0) => {
        const nameOk = __mbNorm(r0.title) === __mbNorm(album);
        const art = (r0['artist-credit'] || []).map((c) => (c && c.name) || '').join(' ');
        const artOk = !wantA || __mbNorm(art).indexOf(wantA) >= 0 || wantA.indexOf(__mbNorm(art)) >= 0;
        const score = (nameOk ? 2 : 0) + (artOk ? 1 : 0);
        if (!best || score > best.score) best = { score, rel: r0 };
      });
      if (!best || best.score < 2) {
        const empty = { ok: true, match: null };
        __mbCache.set(key, { at: Date.now(), data: empty });
        sendJSON(res, empty);
        return;
      }
      const relId = best.rel.id;
      const full = await __mbFetch('https://musicbrainz.org/ws/2/release/' + encodeURIComponent(relId) + '?inc=recordings&fmt=json');
      const media = (full && full.media) || [];
      let totalMs = 0;
      const tracks = [];
      media.forEach((m) => {
        (m.tracks || []).forEach((t) => {
          const len = Number(t.length) || 0;
          totalMs += len;
          tracks.push({ position: t.position, title: t.title, lengthMs: len });
        });
      });
      const data = {
        ok: true,
        match: {
          mbid: relId,
          title: full.title,
          artist: (full['artist-credit'] || []).map((c) => (c && c.name) || '').join(' '),
          date: full.date || '',
          trackCount: tracks.length,
          totalMs: totalMs,
          mediaCount: media.length,
          tracks: tracks.slice(0, 200),
        },
      };
      __mbCache.set(key, { at: Date.now(), data });
      sendJSON(res, data);
    } catch (err) {
      sendJSON(res, { ok: false, error: 'MB_FAILED', message: err.message });
    }
    return;
  }
  if (pn === '/api/apple/library/album/motion') {
    try {
      const catalogId = String(url.searchParams.get('catalogId') || '').trim();
      const name = String(url.searchParams.get('name') || '').trim();
      const artist = String(url.searchParams.get('artist') || '').trim();
      if (!catalogId && !name) { sendJSON(res, { ok: false, error: 'MISSING_ALBUM_IDENTITY', motion: null }); return; }
      let id = catalogId;
      // 资料库专辑**没有 catalogId**（实测 549 张全都没有），所以按「专辑名+艺人」在目录里定位
      if (!id && name) {
        const term = [name, artist].filter(Boolean).join(' ').trim();
        const sp = await appleWebApi.getCatalog('us', '/search', { term: term, types: 'albums', limit: 10 });
        if (sp && sp.ok) {
          const items = (((sp.json.results || {}).albums || {}).data) || [];
          const norm = function (v) { return String(v || '').toLowerCase().replace(/\s+/g, ' ').trim(); };
          const wn = norm(name), wa = norm(artist);
          const scored = items.map(function (it) {
            const at = it.attributes || {};
            const nameOk = norm(at.name) === wn;
            const artistOk = wa && norm(at.artistName).indexOf(wa) >= 0;
            return { id: it.id, score: (nameOk ? 2 : 0) + (artistOk ? 1 : 0) };
          }).filter(function (x) { return x.score > 0; }).sort(function (a, b) { return b.score - a.score; });
          if (scored.length) id = scored[0].id;
        }
      }
      const resolved = id ? await resolveAppleMotionArtwork(id) : null;
      // 取不到 Web token：如实报错，**不缓存成"无动态封面"** ——
      // 否则 token 一恢复，这张专辑也会一直显示没有动态封面。
      if (resolved && resolved.__authFailed) {
        sendJSON(res, {
          ok: false,
          provider: 'apple',
          error: 'APPLE_WEB_NO_BEARER',
          message: 'Apple Web token 不可用，动态封面无法获取。',
          reason: resolved.reason || '',
          motion: null,
          catalogId: id || '',
        }, 503);
        return;
      }
      sendJSON(res, { ok: true, provider: 'apple', motion: resolved || null, catalogId: id || '' });
    } catch (err) {
      console.error('[AppleAlbumMotion]', err);
      sendJSON(res, { ok: false, error: err.message, motion: null }, 500);
    }
    return;
  }

  // 专辑简介：**中文优先，中文里取最完整的**。
  // 实测同一张专辑同一个 id，各区给的内容和语言都不同（美国区总是英文且最长）：
  //   My Dear Melancholy  cn 33 中文 / us 789 英文 / hk 32 中文
  //   Black Panther       cn 202 中文 / us 648 英文 / hk 241 中文 / tw 196 中文
  //   After Hours         cn 759 中文 / us 1539 英文 / hk 842 中文
  //   Pure Heroine        cn 597 中文 / us 2306 英文 / hk 228 中文 / tw 586 中文
  // 所以**不能选最长的**（那会拿到英文），要优先挑中文；只有完全没有中文时才对英文降级。
  // 日文区（jp）单独排除：对中文读者没有价值。
  // 区优先级：**中国大陆区最前**（它是简体，且内容通常最完整）。
  // hk/tw 是繁体 —— 对习惯简体的读者不如 cn，所以只在 cn 没有时才用。
  const APPLE_NOTES_STOREFRONTS = ['cn', 'hk', 'tw', 'us'];
  const APPLE_NOTES_SF_RANK = { cn: 4, hk: 3, tw: 2, us: 1 };
  // 中日韩统一表意文字占比 —— 用来判断这段文案是不是给中文读者看的
  function cjkRatio(text) {
    const t = String(text || '');
    if (!t) return 0;
    const m = t.match(/[\u3400-\u9fff]/g);
    return (m ? m.length : 0) / t.length;
  }

  async function fetchAppleAlbumNotes(catalogId) {
    const id = String(catalogId || '').trim();
    if (!id) return null;
    let best = null;       // { score: [isChinese, length], payload }
    for (const sf of APPLE_NOTES_STOREFRONTS) {
      let page = null;
      try { page = await appleWebApi.getCatalog(sf, '/albums/' + encodeURIComponent(id), {}); } catch (_) { continue; }
      if (!page || !page.ok) continue;
      const entry = ((page.json && page.json.data) || [])[0] || null;
      if (!entry) continue;
      const attrs = entry.attributes || {};
      const notes = attrs.editorialNotes || {};
      const std = String(notes.standard || '');
      const sh = String(notes.short || '');
      const text = std || sh;
      if (!text) continue;
      const isChinese = cjkRatio(std || sh) >= 0.3;
      const payload = {
        catalogAlbumId: id,
        storefront: sf,
        editorialNotes: { standard: std, short: sh },
        copyright: String(attrs.copyright || ''),
        recordLabel: String(attrs.recordLabel || ''),
        upc: String(attrs.upc || ''),
        releaseDate: String(attrs.releaseDate || ''),
      };
      // 排序键：中文优先 > 区优先级（cn 简体最前）> 文案长度
      const score = [isChinese ? 1 : 0, APPLE_NOTES_SF_RANK[sf] || 0, text.length];
      const better = !best
        || score[0] > best.score[0]
        || (score[0] === best.score[0] && score[1] > best.score[1])
        || (score[0] === best.score[0] && score[1] === best.score[1] && score[2] > best.score[2]);
      if (better) best = { score: score, payload: payload };
      // 已经拿到 cn 的中文，就不必再看 hk/tw/us
      if (score[0] === 1 && sf === 'cn') break;
    }
    return best ? best.payload : null;
  }

  if (pn === '/api/apple/library/album/notes') {
    try {
      const id = url.searchParams.get('id') || '';
      // 先拿既有的「库内专辑 -> catalog 专辑」映射（cn 优先，那步没问题）
      let notes = await albumNotesFor(id);
      // 再用多区重取一遍简介，取最长的（美国区通常最全）
      const catalogId = notes && notes.catalogAlbumId;
      if (catalogId) {
        const better = await fetchAppleAlbumNotes(catalogId);
        if (better) {
          const curText = String((notes.editorialNotes || {}).standard || (notes.editorialNotes || {}).short || '');
          const newText = String((better.editorialNotes || {}).standard || (better.editorialNotes || {}).short || '');
          const curChinese = cjkRatio(curText) >= 0.3;
          const newChinese = cjkRatio(newText) >= 0.3;
          const curRank = APPLE_NOTES_SF_RANK[String(notes.storefront || '')] || 0;
          const newRank = APPLE_NOTES_SF_RANK[String(better.storefront || '')] || 0;
          // 同一套排序：中文优先 > 简体区优先 > 更长
          const takeBetter = (newChinese && !curChinese)
            || (newChinese === curChinese && newRank > curRank)
            || (newChinese === curChinese && newRank === curRank && newText.length > curText.length);
          if (takeBetter) notes = Object.assign({}, notes, better);
        }
      }
      sendJSON(res, { ok: true, libraryAlbumId: id, albumNotes: notes });
    } catch (err) {
      sendJSON(res, { ok: false, error: err.message }, 500);
    }
    return;
  }

  // 专辑曲目重建：从本地索引取候选，再走 Catalog 校验归属。
  // 只返回资料库中真实保存且通过身份校验的曲目；Catalog 不参与补全。
  // 已对全部 549 张专辑抽样验证（80 张实测 verified 73 + 名称差异 6 + 无候选 1），
  // 故不再限制白名单。
  if (pn === '/api/apple/library/album/rebuilt') {
    try {
      const id = url.searchParams.get('id') || '';
      const name = url.searchParams.get('name') || '';
      const artist = url.searchParams.get('artist') || '';
      const rebuilt = await rebuildAlbumTracks({ id: id, name: name, artist: artist });
      sendJSON(res, rebuilt);
    } catch (err) {
      console.error('[AppleMusicLibraryAlbumRebuilt]', err);
      sendJSON(res, { ok: false, error: err.message }, 500);
    }
    return;
  }

  if (pn === '/api/apple/library/album/tracks') {
    try {
      const id = url.searchParams.get('id') || url.searchParams.get('albumId') || '';
      const limit = Math.max(1, Math.min(200, parseInt(url.searchParams.get('limit') || '100', 10) || 100));
      const offset = Math.max(0, parseInt(url.searchParams.get('offset') || '0', 10) || 0);
      sendJSON(res, await handleAppleLibraryAlbumTracksWeb(id, { limit, offset }));
    } catch (err) {
      console.error('[AppleMusicLibraryAlbumTracks]', err);
      sendJSON(res, { provider: 'apple', libraryAlbumId: '', songs: [], total: 0, error: err.message }, 500);
    }
    return;
  }

  if (pn === '/api/apple/library/albums') {
    try {
      const limit = Math.max(1, Math.min(1000, parseInt(url.searchParams.get('limit') || '300', 10) || 300));
      const offset = Math.max(0, parseInt(url.searchParams.get('offset') || '0', 10) || 0);
      sendJSON(res, await handleAppleLibraryAlbums({ limit, offset }));
    } catch (err) {
      console.error('[AppleMusicLibraryAlbums]', err);
      sendJSON(res, { provider: 'apple', loggedIn: false, error: err.message, albums: [], total: 0, sortedBy: 'dateAdded', sortDirection: 'desc' }, 500);
    }
    return;
  }

  if (pn === '/api/apple/album/detail') {
    try {
      const id = url.searchParams.get('id') || url.searchParams.get('albumId') || '';
      const limit = Math.max(1, Math.min(100, parseInt(url.searchParams.get('limit') || '80', 10) || 80));
      sendJSON(res, await handleAppleAlbumDetailWeb(id, { limit }));
    } catch (err) {
      console.error('[AppleMusicAlbumDetail]', err);
      sendJSON(res, { provider: 'apple', error: err.message, album: null, songs: [] }, 500);
    }
    return;
  }


  if (pn === '/api/apple/song/url') {
    try {
      sendJSON(res, await handleAppleSongUrl({
        id: url.searchParams.get('id') || '',
        providerSongId: url.searchParams.get('providerSongId') || '',
        appleId: url.searchParams.get('appleId') || '',
      }));
    } catch (err) {
      console.error('[AppleMusicSongUrl]', err);
      sendJSON(res, { provider: 'apple', url: '', playable: false, error: err.message }, 500);
    }
    return;
  }

  if (pn === '/api/apple/lyric') {
    try {
      const id = url.searchParams.get('id') || '';
      // Apple Music 歌词来自本地官方 TTML 缓存: 支持 id 精确匹配, 也支持
      // title/artist (+album) 匹配 (外部 SMTC 播放只有元数据, 没有 catalog id)。
      sendJSON(res, await handleAppleLyric(id, {
        title: url.searchParams.get('title') || '',
        artist: url.searchParams.get('artist') || '',
        album: url.searchParams.get('album') || '',
        durationSec: Number(url.searchParams.get('duration') || 0) || 0,
      }));
    } catch (err) {
      console.error('[AppleMusicLyric]', err);
      sendJSON(res, { provider: 'apple', error: err.message, lyric: '', tlyric: '', yrc: '', ytlrc: '' }, 500);
    }
    return;
  }

  if (pn === '/api/qishui/login/qrcode') {
    try {
      const result = await qishuiQrLogin.createQrCode();
      const data = result && result.data || {};
      sendJSON(res, {
        provider: 'qishui',
        token: String(data.token || ''),
        qrcode: String(data.qrcode || ''),
        qrcodeIndexUrl: String(data.qrcode_index_url || ''),
        expireTime: Number(data.expire_time || 0),
        message: '请使用抖音 App 扫码并确认登录',
      });
    } catch (err) {
      console.error('[QishuiQRCode]', err);
      sendJSON(res, {
        provider: 'qishui',
        token: '',
        qrcode: '',
        error: err && err.code || 'QISHUI_QR_CREATE_FAILED',
        message: err && err.message || '汽水音乐二维码生成失败',
      }, 500);
    }
    return;
  }

  if (pn === '/api/qishui/login/check') {
    try {
      const token = String(url.searchParams.get('token') || '').trim();
      if (!token) {
        sendJSON(res, {
          provider: 'qishui',
          loggedIn: false,
          status: 'missing_token',
          error: 'QISHUI_QR_TOKEN_REQUIRED',
          message: '二维码登录 token 缺失',
        }, 400);
        return;
      }
      const result = await qishuiQrLogin.checkQrConnect(token);
      const data = result && result.data || {};
      const errorCode = Number(data.error_code || 0);
      const bridgeStatus = qishuiQrLogin.getStatus();
      if (bridgeStatus.loggedIn) {
        const cookie = qishuiQrLogin.getCookie();
        if (!qishuiCookieHasLogin(cookie)) throw new Error('QISHUI_QR_SESSION_COOKIE_MISSING');
        saveQishuiCookie(cookie);
        const status = await handleQishuiStatus(qishuiCookie);
        sendJSON(res, {
          ...status,
          provider: 'qishui',
          ok: true,
          loggedIn: true,
          webSession: true,
          cookieReady: true,
          status: 'confirmed',
          errorCode: 0,
          error_code: 0,
          message: '登录成功',
        });
        return;
      }
      let status = String(data.status || '').trim();
      if (errorCode === 2) status = 'expired';
      else if (errorCode === 7) status = 'rate_limited';
      else if (status === '2') status = 'scanned';
      else if (!status || status === '1') status = 'waiting';
      sendJSON(res, {
        provider: 'qishui',
        loggedIn: false,
        status,
        errorCode,
        error_code: errorCode,
        retryAfterMs: errorCode === 7 ? 60000 : 0,
        message: result && result.message || data.description || '',
      });
    } catch (err) {
      console.error('[QishuiLoginCheck]', err);
      const cancelled = err && err.code === 'QISHUI_MFA_CANCELLED';
      sendJSON(res, {
        provider: 'qishui',
        loggedIn: false,
        status: cancelled ? 'mfa_cancelled' : 'error',
        error: err && err.code || 'QISHUI_QR_CHECK_FAILED',
        message: err && err.message || '汽水音乐登录状态检查失败',
      }, cancelled ? 409 : 500);
    }
    return;
  }

  if (pn === '/api/qishui/status' || pn === '/api/qishui/login/status') {
    try {
      sendJSON(res, await handleQishuiStatus(qishuiCookie));
    } catch (err) {
      console.error('[QishuiStatus]', err);
      sendJSON(res, { provider: 'qishui', configured: false, loggedIn: false, error: err.message }, 500);
    }
    return;
  }

  if (pn === '/api/qishui/logout') {
    try {
      await qishuiQrLogin.clear();
      saveQishuiCookie('');
      sendJSON(res, { ...clearQishuiAccessToken(), webSession: false, cookieReady: false, configured: getQishuiStatus('').configured, loggedIn: getQishuiStatus('').loggedIn });
    } catch (err) {
      console.error('[QishuiLogout]', err);
      sendJSON(res, { provider: 'qishui', ok: false, error: err.message }, 500);
    }
    return;
  }

  if (pn === '/api/qishui/search') {
    try {
      const kw = url.searchParams.get('keywords') || '';
      const limit = Math.max(4, Math.min(20, parseInt(url.searchParams.get('limit') || '12', 10) || 12));
      const offset = Math.max(0, parseInt(url.searchParams.get('offset') || '0', 10) || 0);
      sendJSON(res, await handleQishuiSearch(kw, limit, qishuiCookie, offset));
    } catch (err) {
      console.error('[QishuiSearch]', err);
      sendJSON(res, { provider: 'qishui', configured: getQishuiStatus(qishuiCookie).configured, error: err.message, songs: [] }, 500);
    }
    return;
  }

  if (pn === '/api/qishui/feed') {
    try {
      const limit = Math.max(4, Math.min(12, parseInt(url.searchParams.get('limit') || '8', 10) || 8));
      sendJSON(res, await handleQishuiFeed(limit, qishuiCookie));
    } catch (err) {
      console.error('[QishuiFeed]', err);
      sendJSON(res, { provider: 'qishui', configured: getQishuiStatus(qishuiCookie).configured, error: err.message, songs: [] }, 500);
    }
    return;
  }

  if (pn === '/api/qishui/user/playlists') {
    try {
      sendJSON(res, await handleQishuiUserPlaylists(qishuiCookie));
    } catch (err) {
      console.error('[QishuiUserPlaylists]', err);
      sendJSON(res, { provider: 'qishui', loggedIn: getQishuiStatus(qishuiCookie).configured, configured: getQishuiStatus(qishuiCookie).configured, error: err.message, playlists: [] }, 500);
    }
    return;
  }

  if (pn === '/api/qishui/playlist/tracks') {
    try {
      const id = url.searchParams.get('id') || 'qishui-feed';
      const limit = parseInt(url.searchParams.get('limit') || '0', 10) || 0;
      const offset = parseInt(url.searchParams.get('offset') || '0', 10) || 0;
      sendJSON(res, await handleQishuiPlaylistTracks(id, limit || offset ? { limit: limit || 50, offset } : {}, qishuiCookie));
    } catch (err) {
      console.error('[QishuiPlaylistTracks]', err);
      sendJSON(res, { provider: 'qishui', configured: getQishuiStatus(qishuiCookie).configured, error: err.message, tracks: [] }, 500);
    }
    return;
  }

  if (pn === '/api/qishui/song/like/check') {
    try {
      const ids = String(url.searchParams.get('ids') || url.searchParams.get('id') || '')
        .split(',').map(value => value.trim()).filter(Boolean);
      sendJSON(res, await handleQishuiCheckTracksLiked(ids, qishuiCookie));
    } catch (err) {
      console.error('[QishuiLikeCheck]', err);
      sendJSON(res, { provider: 'qishui', liked: {}, error: err.message }, 500);
    }
    return;
  }

  if (pn === '/api/qishui/song/like') {
    try {
      if (req.method !== 'POST') {
        sendJSON(res, { provider: 'qishui', success: false, error: 'METHOD_NOT_ALLOWED' }, 405);
        return;
      }
      const body = await readRequestBody(req);
      const song = body.song || body;
      const id = song.providerSongId || song.trackId || song.id || '';
      const liked = String(body.like != null ? body.like : 'true') !== 'false';
      const result = await handleQishuiSetTrackLiked(id, liked, qishuiCookie);
      sendJSON(res, Object.assign({ success: true }, result));
    } catch (err) {
      console.error('[QishuiLike]', err);
      sendJSON(res, { provider: 'qishui', success: false, error: err.message }, /COOKIE_REQUIRED|login/i.test(String(err.message)) ? 401 : 500);
    }
    return;
  }

  if (pn === '/api/qishui/playlist/collect') {
    try {
      if (req.method !== 'POST') {
        sendJSON(res, { provider: 'qishui', success: false, error: 'METHOD_NOT_ALLOWED' }, 405);
        return;
      }
      const body = await readRequestBody(req);
      const collected = String(body.collected != null ? body.collected : 'true') !== 'false';
      const result = await handleQishuiSetPlaylistCollected(body.id || body.playlistId || '', collected, qishuiCookie);
      sendJSON(res, Object.assign({ success: true }, result));
    } catch (err) {
      console.error('[QishuiPlaylistCollect]', err);
      sendJSON(res, { provider: 'qishui', success: false, error: err.message }, 500);
    }
    return;
  }

  if (pn === '/api/qishui/playlist/add-song') {
    try {
      if (req.method !== 'POST') {
        sendJSON(res, { provider: 'qishui', success: false, error: 'METHOD_NOT_ALLOWED' }, 405);
        return;
      }
      const body = await readRequestBody(req);
      sendJSON(res, await handleQishuiPlaylistAddSong(body.pid || body.playlistId || '', body.song || body, qishuiCookie));
    } catch (err) {
      console.error('[QishuiPlaylistAddSong]', err);
      sendJSON(res, { provider: 'qishui', success: false, error: err.message }, 500);
    }
    return;
  }

  if (pn === '/api/qishui/album/collect') {
    try {
      if (req.method !== 'POST') {
        sendJSON(res, { provider: 'qishui', success: false, error: 'METHOD_NOT_ALLOWED' }, 405);
        return;
      }
      const body = await readRequestBody(req);
      const collected = String(body.collected != null ? body.collected : 'true') !== 'false';
      const result = await handleQishuiSetAlbumCollected(body.id || body.albumId || '', collected, qishuiCookie);
      sendJSON(res, Object.assign({ success: true }, result));
    } catch (err) {
      console.error('[QishuiAlbumCollect]', err);
      sendJSON(res, { provider: 'qishui', success: false, error: err.message }, 500);
    }
    return;
  }

  if (pn === '/api/qishui/song/comments') {
    try {
      const id = url.searchParams.get('id') || url.searchParams.get('trackId') || '';
      if (req.method === 'POST') {
        const body = await readRequestBody(req);
        sendJSON(res, await handleQishuiCreateComment(id || body.id || body.trackId || '', body.content || body.text || '', qishuiCookie));
      } else {
        const limit = Math.max(1, Math.min(50, parseInt(url.searchParams.get('limit') || '18', 10) || 18));
        sendJSON(res, await handleQishuiComments(id, {
          limit,
          cursor: url.searchParams.get('cursor') || '',
        }, qishuiCookie));
      }
    } catch (err) {
      console.error('[QishuiComments]', err);
      sendJSON(res, { provider: 'qishui', comments: [], error: err.message }, 500);
    }
    return;
  }

  if (pn === '/api/qishui/song/url') {
    try {
      sendJSON(res, await handleQishuiSongUrl({
        id: url.searchParams.get('id') || url.searchParams.get('trackId') || '',
        quality: url.searchParams.get('quality') || '',
        vipRequired: url.searchParams.get('vipRequired') || '',
        needVip: url.searchParams.get('needVip') || url.searchParams.get('need_vip') || '',
        onlyVipPlayable: url.searchParams.get('onlyVipPlayable') || url.searchParams.get('only_vip_playable') || '',
        privilege: url.searchParams.get('privilege') || url.searchParams.get('mediaPrivilege') || url.searchParams.get('media_privilege') || '',
        fee: url.searchParams.get('fee') || '',
      }, qishuiCookie));
    } catch (err) {
      console.error('[QishuiSongUrl]', err);
      sendJSON(res, { provider: 'qishui', url: '', playable: false, error: err.message }, 500);
    }
    return;
  }

  if (pn === '/api/qishui/lyric') {
    try {
      const id = url.searchParams.get('id') || url.searchParams.get('trackId') || '';
      sendJSON(res, await handleQishuiLyric(id, qishuiCookie));
    } catch (err) {
      console.error('[QishuiLyric]', err);
      sendJSON(res, { provider: 'qishui', error: err.message, lyric: '', tlyric: '' }, 500);
    }
    return;
  }

  if (pn === '/api/kugou/song/url') {
    try {
      const info = await handleKugouSongUrl({
        hash: url.searchParams.get('hash') || url.searchParams.get('id') || '',
        albumId: url.searchParams.get('albumId') || url.searchParams.get('album_id') || '',
        albumAudioId: url.searchParams.get('albumAudioId') || url.searchParams.get('album_audio_id') || url.searchParams.get('mixSongId') || '',
        mixSongId: url.searchParams.get('mixSongId') || url.searchParams.get('albumAudioId') || url.searchParams.get('album_audio_id') || '',
        hqHash: url.searchParams.get('hqHash') || url.searchParams.get('hq_hash') || '',
        sqHash: url.searchParams.get('sqHash') || url.searchParams.get('sq_hash') || '',
        resHash: url.searchParams.get('resHash') || url.searchParams.get('res_hash') || '',
        quality: url.searchParams.get('quality') || '',
        vipRequired: url.searchParams.get('vipRequired') || '',
        needVip: url.searchParams.get('needVip') || url.searchParams.get('need_vip') || '',
        onlyVipPlayable: url.searchParams.get('onlyVipPlayable') || url.searchParams.get('only_vip_playable') || '',
        privilege: url.searchParams.get('privilege') || url.searchParams.get('mediaPrivilege') || url.searchParams.get('media_privilege') || '',
        fee: url.searchParams.get('fee') || '',
      }, kugouCookie);
      sendJSON(res, info);
    } catch (err) {
      console.error('[KugouSongUrl]', err);
      sendJSON(res, { provider: 'kugou', url: '', playable: false, error: err.message }, 500);
    }
    return;
  }

  if (pn === '/api/kugou/lyric') {
    try {
      const hash = url.searchParams.get('hash') || url.searchParams.get('id') || '';
      const albumAudioId = url.searchParams.get('albumAudioId') || url.searchParams.get('album_audio_id') || '';
      const duration = url.searchParams.get('duration') || '';
      if (!hash) { sendJSON(res, { provider: 'kugou', error: 'Missing Kugou hash', lyric: '' }, 400); return; }
      const data = await handleKugouLyric(hash, albumAudioId, duration);
      sendJSON(res, data);
    } catch (err) {
      console.error('[KugouLyric]', err);
      sendJSON(res, { provider: 'kugou', error: err.message, lyric: '' }, 500);
    }
    return;
  }

  if (pn === '/api/kugou/login/status') {
    try {
      sendJSON(res, await getKugouLoginInfo(kugouCookie));
    } catch (err) {
      console.error('[KugouLoginStatus]', err);
      sendJSON(res, { provider: 'kugou', loggedIn: false, error: err.message }, 500);
    }
    return;
  }

  if (pn === '/api/kugou/login/cookie') {
    try {
      const body = await readRequestBody(req);
      const raw = body.cookie || body.data || body.text || '';
      const normalized = normalizeKugouCookieInput(raw);
      const auth = extractKugouAuth(normalized);
      if (!auth.loggedIn && !parseCookieString(normalized).kg_mid) {
        sendJSON(res, { provider: 'kugou', loggedIn: false, error: 'INVALID_KUGOU_COOKIE', message: '酷狗 cookie 无效或缺少登录标识' }, 400);
        return;
      }
      saveKugouCookie(normalized);
      const info = await getKugouLoginInfo(kugouCookie);
      sendJSON(res, { ...info, saved: true, partial: auth.loggedIn && !auth.playbackReady });
    } catch (err) {
      console.error('[KugouLoginCookie]', err);
      sendJSON(res, { provider: 'kugou', loggedIn: false, error: err.message }, 500);
    }
    return;
  }

  if (pn === '/api/kugou/logout') {
    saveKugouCookie('');
    sendJSON(res, { provider: 'kugou', loggedIn: false, ok: true });
    return;
  }

  if (pn === '/api/kugou/user/playlists') {
    try {
      sendJSON(res, await handleKugouUserPlaylists(kugouCookie));
    } catch (err) {
      console.error('[KugouUserPlaylists]', err);
      sendJSON(res, { provider: 'kugou', loggedIn: false, error: err.message, playlists: [] }, 500);
    }
    return;
  }

  if (pn === '/api/kugou/playlist/tracks') {
    try {
      const id = url.searchParams.get('id') || url.searchParams.get('global_collection_id') || '';
      const paged = url.searchParams.has('limit') || url.searchParams.has('offset');
      const limit = Math.max(10, Math.min(50, parseInt(url.searchParams.get('limit') || '50', 10) || 50));
      const offset = Math.max(0, parseInt(url.searchParams.get('offset') || '0', 10) || 0);
      sendJSON(res, await handleKugouPlaylistTracks(id, kugouCookie, paged ? { limit, offset, paged: true } : {}));
    } catch (err) {
      console.error('[KugouPlaylistTracks]', err);
      sendJSON(res, { provider: 'kugou', error: err.message, tracks: [] }, 500);
    }
    return;
  }

  if (pn === '/api/kugou/song/like/check') {
    try {
      if (!kugouCookieHasPlayback(kugouCookie)) {
        sendJSON(res, { provider: 'kugou', loggedIn: false, liked: {}, error: 'KUGOU_AUTH_REQUIRED' });
        return;
      }
      const hashes = url.searchParams.get('hashes') || url.searchParams.get('hash') || '';
      sendJSON(res, await handleKugouLikeCheck({ hashes }, kugouCookie));
    } catch (err) {
      console.error('[KugouLikeCheck]', err);
      sendJSON(res, { provider: 'kugou', liked: {}, error: err.message }, 500);
    }
    return;
  }

  if (pn === '/api/kugou/song/like') {
    try {
      if (!kugouCookieHasPlayback(kugouCookie)) {
        sendJSON(res, { provider: 'kugou', success: false, error: 'KUGOU_AUTH_REQUIRED' }, 401);
        return;
      }
      const body = req.method === 'POST' ? await readRequestBody(req) : {};
      const song = body.song || {};
      const like = String(body.like != null ? body.like : (url.searchParams.get('like') || 'true')) !== 'false';
      sendJSON(res, await handleKugouLikeToggle(song, like, kugouCookie));
    } catch (err) {
      console.error('[KugouLike]', err);
      sendJSON(res, { provider: 'kugou', success: false, error: err.message }, 500);
    }
    return;
  }

  if (pn === '/api/kugou/playlist/add-song') {
    try {
      if (!kugouCookieHasPlayback(kugouCookie)) {
        sendJSON(res, { provider: 'kugou', success: false, error: 'KUGOU_AUTH_REQUIRED' }, 401);
        return;
      }
      const body = req.method === 'POST' ? await readRequestBody(req) : {};
      const pid = body.pid || url.searchParams.get('pid') || '';
      const song = body.song || body;
      if (!pid) { sendJSON(res, { provider: 'kugou', success: false, error: 'Missing playlist id' }, 400); return; }
      sendJSON(res, await handleKugouPlaylistAddSong(pid, song, kugouCookie));
    } catch (err) {
      console.error('[KugouPlaylistAddSong]', err);
      sendJSON(res, { provider: 'kugou', success: false, error: err.message }, 500);
    }
    return;
  }

  if (pn === '/api/qq/song/url') {
    try {
      const mid = url.searchParams.get('mid') || url.searchParams.get('id') || '';
      const mediaMid = url.searchParams.get('mediaMid') || url.searchParams.get('media_mid') || '';
      const quality = url.searchParams.get('quality') || '';
      const playbackHints = {
        vipRequired: url.searchParams.get('vipRequired') || '',
        needVip: url.searchParams.get('needVip') || url.searchParams.get('need_vip') || '',
        onlyVipPlayable: url.searchParams.get('onlyVipPlayable') || url.searchParams.get('only_vip_playable') || '',
        privilege: url.searchParams.get('privilege') || url.searchParams.get('mediaPrivilege') || url.searchParams.get('media_privilege') || '',
        fee: url.searchParams.get('fee') || ''
      };
      const info = await handleQQSongUrl(mid, mediaMid, quality, playbackHints);
      sendJSON(res, info);
    } catch (err) {
      console.error('[QQSongUrl]', err);
      sendJSON(res, { provider: 'qq', url: '', playable: false, error: err.message }, 500);
    }
    return;
  }

  if (pn === '/api/qq/lyric') {
    try {
      const mid = url.searchParams.get('mid') || url.searchParams.get('songmid') || '';
      const id = url.searchParams.get('id') || url.searchParams.get('qqId') || '';
      if (!mid && !id) { sendJSON(res, { provider: 'qq', error: 'Missing QQ song mid or id', lyric: '' }, 400); return; }
      const data = await handleQQLyric(mid, id);
      sendJSON(res, data);
    } catch (err) {
      console.error('[QQLyric]', err);
      sendJSON(res, { provider: 'qq', error: err.message, lyric: '' }, 500);
    }
    return;
  }

  // ---------- 歌曲URL ----------
  if (pn === '/api/qq/login/status') {
    try {
      const forceVip = /^(1|true|yes)$/i.test(String(url.searchParams.get('forceVip') || url.searchParams.get('force') || ''));
      const info = await getQQLoginInfo({ forceVip, forceCookie: forceVip });
      sendJSON(res, info);
    } catch (err) {
      console.error('[QQLoginStatus]', err);
      sendJSON(res, { provider: 'qq', loggedIn: false, error: err.message }, 500);
    }
    return;
  }

  if (pn === '/api/qq/login/cookie') {
    try {
      const body = await readRequestBody(req);
      const raw = body.cookie || body.data || body.text || '';
      const normalized = normalizeQQCookieInput(raw);
      const obj = parseCookieString(normalized);
      if (!qqCookieUin(obj) || !qqCookiePlaybackKey(obj)) {
        const hasWebSession = !!(qqCookieUin(obj) && qqCookieMusicKey(obj));
        sendJSON(res, {
          provider: 'qq',
          loggedIn: false,
          partial: hasWebSession,
          error: hasWebSession ? 'QQ_PLAYBACK_AUTH_INCOMPLETE' : 'INVALID_QQ_COOKIE',
          message: hasWebSession
            ? 'QQ 账号验证已完成，但 QQ 音乐播放授权尚未生成，请重新打开官方登录窗口完成授权'
            : 'QQ cookie 缺少 uin 或有效 QQ 音乐播放票据',
        }, 400);
        return;
      }
      saveQQCookie(normalized);
      const info = await getQQLoginInfo({ forceVip: true, forceCookie: true });
      sendJSON(res, { ...info, saved: true });
    } catch (err) {
      console.error('[QQLoginCookie]', err);
      sendJSON(res, { provider: 'qq', loggedIn: false, error: err.message }, 500);
    }
    return;
  }

  if (pn === '/api/qq/logout') {
    saveQQCookie('');
    sendJSON(res, { provider: 'qq', ok: true, loggedIn: false });
    return;
  }

  if (pn === '/api/qq/user/playlists') {
    try {
      const data = await handleQQUserPlaylists();
      sendJSON(res, data);
    } catch (err) {
      console.error('[QQUserPlaylists]', err);
      sendJSON(res, { provider: 'qq', loggedIn: false, error: err.message, playlists: [] }, 500);
    }
    return;
  }

  if (pn === '/api/qq/playlist/tracks') {
    try {
      const id = url.searchParams.get('id') || url.searchParams.get('disstid') || '';
      const data = await handleQQPlaylistTracks(id, {
        limit: url.searchParams.get('limit') || '',
        offset: url.searchParams.get('offset') || '0',
      });
      sendJSON(res, data);
    } catch (err) {
      console.error('[QQPlaylistTracks]', err);
      sendJSON(res, { provider: 'qq', error: err.message, tracks: [] }, 500);
    }
    return;
  }

  if (pn === '/api/qq/artist/detail') {
    try {
      const mid = url.searchParams.get('mid') || url.searchParams.get('singermid') || '';
      const limit = Math.max(10, Math.min(80, parseInt(url.searchParams.get('limit') || '36', 10) || 36));
      if (!mid) {
        sendJSON(res, { provider: 'qq', error: 'MISSING_SINGER_MID', artist: null, songs: [] }, 400);
        return;
      }
      const data = await handleQQArtistDetail(mid, limit);
      sendJSON(res, data);
    } catch (err) {
      console.error('[QQArtistDetail]', err);
      sendJSON(res, { provider: 'qq', error: err.message, artist: null, songs: [] }, 500);
    }
    return;
  }

  if (pn === '/api/qq/album/detail') {
    try {
      const mid = url.searchParams.get('mid') || url.searchParams.get('albummid') || url.searchParams.get('albumMid') || '';
      const limit = Math.max(10, Math.min(120, parseInt(url.searchParams.get('limit') || '80', 10) || 80));
      if (!mid) {
        sendJSON(res, { provider: 'qq', error: 'MISSING_ALBUM_MID', album: null, songs: [] }, 400);
        return;
      }
      sendJSON(res, await handleQQAlbumDetail(mid, limit));
    } catch (err) {
      console.error('[QQAlbumDetail]', err);
      sendJSON(res, { provider: 'qq', error: err.message, album: null, songs: [] }, 500);
    }
    return;
  }

  if (pn === '/api/qq/song/comments') {
    try {
      const id = url.searchParams.get('id') || url.searchParams.get('qqId') || '';
      const mid = url.searchParams.get('mid') || url.searchParams.get('songmid') || '';
      const limit = Math.max(6, Math.min(50, parseInt(url.searchParams.get('limit') || '20', 10) || 20));
      const offset = Math.max(0, parseInt(url.searchParams.get('offset') || '0', 10) || 0);
      const data = await handleQQSongComments(id, mid, limit, offset);
      sendJSON(res, data);
    } catch (err) {
      console.error('[QQSongComments]', err);
      sendJSON(res, { provider: 'qq', error: err.message, comments: [] }, 500);
    }
    return;
  }

  if (pn === '/api/podcast/search') {
    try {
      const kw = String(url.searchParams.get('keywords') || '').trim();
      const limit = Math.max(6, Math.min(30, parseInt(url.searchParams.get('limit') || '18', 10) || 18));
      if (!kw) { sendJSON(res, { podcasts: [] }); return; }
      const r = await cloudsearch({ keywords: kw, type: 1009, limit, cookie: userCookie, timestamp: Date.now() });
      const result = (r.body && r.body.result) || {};
      const raw = result.djRadios || result.djradios || result.radios || [];
      const podcasts = raw.map(mapPodcastRadio).filter(p => p.id);
      sendJSON(res, { podcasts, total: result.djRadiosCount || result.djradiosCount || podcasts.length });
    } catch (err) {
      console.error('[PodcastSearch]', err);
      sendJSON(res, { error: err.message, podcasts: [] }, 500);
    }
    return;
  }

  if (pn === '/api/podcast/hot') {
    try {
      const limit = Math.max(6, Math.min(30, parseInt(url.searchParams.get('limit') || '18', 10) || 18));
      const offset = Math.max(0, parseInt(url.searchParams.get('offset') || '0', 10) || 0);
      const r = await dj_hot({ limit, offset, cookie: userCookie, timestamp: Date.now() });
      const body = r.body || {};
      const raw = body.djRadios || body.djradios || body.radios || body.data || [];
      const podcasts = (Array.isArray(raw) ? raw : []).map(mapPodcastRadio).filter(p => p.id);
      sendJSON(res, { podcasts, more: !!body.hasMore });
    } catch (err) {
      console.error('[PodcastHot]', err);
      sendJSON(res, { error: err.message, podcasts: [] }, 500);
    }
    return;
  }

  if (pn === '/api/podcast/detail') {
    try {
      const rid = url.searchParams.get('id') || url.searchParams.get('rid');
      if (!rid) { sendJSON(res, { error: 'Missing podcast id' }, 400); return; }
      const r = await dj_detail({ rid, cookie: userCookie, timestamp: Date.now() });
      const body = r.body || {};
      const radio = mapPodcastRadio(body.data || body.djRadio || body.radio || body);
      sendJSON(res, { podcast: radio });
    } catch (err) {
      console.error('[PodcastDetail]', err);
      sendJSON(res, { error: err.message }, 500);
    }
    return;
  }

  if (pn === '/api/podcast/programs') {
    try {
      const rid = url.searchParams.get('id') || url.searchParams.get('rid');
      if (!rid) { sendJSON(res, { error: 'Missing podcast id', programs: [] }, 400); return; }
      const limit = Math.max(10, Math.min(60, parseInt(url.searchParams.get('limit') || '30', 10) || 30));
      const offset = Math.max(0, parseInt(url.searchParams.get('offset') || '0', 10) || 0);
      const r = await dj_program({ rid, limit, offset, asc: false, cookie: userCookie, timestamp: Date.now() });
      const body = r.body || {};
      const raw = body.programs || (body.data && (body.data.list || body.data.programs)) || [];
      const radio = raw[0] && raw[0].radio ? mapPodcastRadio(raw[0].radio) : { id: rid, rid };
      const programs = (Array.isArray(raw) ? raw : [])
        .map(p => mapPodcastProgram(p, radio))
        .filter(p => p.id && p.name);
      sendJSON(res, { radio, programs, more: !!body.more, total: body.count || programs.length });
    } catch (err) {
      console.error('[PodcastPrograms]', err);
      sendJSON(res, { error: err.message, programs: [] }, 500);
    }
    return;
  }

  if (pn === '/api/podcast/my') {
    try {
      const info = await getLoginInfo();
      if (!info.loggedIn || !info.userId) {
        const empty = ['collect', 'created', 'liked'].map(k => podcastCollectionMeta(k, []));
        sendJSON(res, { loggedIn: false, collections: empty });
        return;
      }
      const keys = ['collect', 'created', 'liked'];
      const collections = await Promise.all(keys.map(async key => {
        try {
          const data = await fetchMyPodcastItems(key, info, 12, 0);
          return podcastCollectionMeta(key, data.items || []);
        } catch (e) {
          console.warn('[MyPodcast]', key, e.message);
          return podcastCollectionMeta(key, []);
        }
      }));
      sendJSON(res, { loggedIn: true, collections });
    } catch (err) {
      console.error('[MyPodcast]', err);
      sendJSON(res, { error: err.message, collections: [] }, 500);
    }
    return;
  }

  if (pn === '/api/podcast/my/items') {
    try {
      const info = await getLoginInfo();
      if (!info.loggedIn || !info.userId) { sendJSON(res, { loggedIn: false, items: [] }); return; }
      const key = String(url.searchParams.get('key') || 'collect');
      const limit = parseInt(url.searchParams.get('limit') || '48', 10) || 48;
      const offset = parseInt(url.searchParams.get('offset') || '0', 10) || 0;
      const data = await fetchMyPodcastItems(key, info, limit, offset);
      sendJSON(res, { loggedIn: true, key, ...podcastCollectionMeta(key, data.items || []), itemType: data.itemType, items: data.items || [] });
    } catch (err) {
      console.error('[MyPodcastItems]', err);
      sendJSON(res, { error: err.message, items: [] }, 500);
    }
    return;
  }

  if (pn === '/api/album/detail') {
    try {
      const id = url.searchParams.get('id') || url.searchParams.get('albumId') || '';
      const limit = Math.max(10, Math.min(120, parseInt(url.searchParams.get('limit') || '80', 10) || 80));
      if (!id) {
        sendJSON(res, { provider: 'netease', error: 'Missing album id', album: null, songs: [] }, 400);
        return;
      }
      sendJSON(res, await handleNeteaseAlbumDetail(id, limit));
    } catch (err) {
      console.error('[AlbumDetail]', err);
      sendJSON(res, { provider: 'netease', error: err.message, album: null, songs: [] }, 500);
    }
    return;
  }

  if (pn === '/api/album/subscribe') {
    try {
      const info = await requireLogin(res);
      if (!info) return;
      const body = req.method === 'POST' ? await readRequestBody(req) : {};
      const id = body.id || body.albumId || url.searchParams.get('id') || '';
      const subscribed = String(body.subscribed != null ? body.subscribed : (url.searchParams.get('subscribed') || 'true')) !== 'false';
      if (!id) { sendJSON(res, { success: false, error: 'Missing album id' }, 400); return; }
      const result = await album_sub({ id, t: subscribed ? 1 : 0, cookie: userCookie, timestamp: Date.now() });
      const code = normalizeApiCode(result);
      sendJSON(res, { provider: 'netease', id, subscribed, success: code === 200, code, body: result.body || result });
    } catch (err) {
      console.error('[AlbumSubscribe]', err);
      sendJSON(res, { provider: 'netease', success: false, error: err.message }, 500);
    }
    return;
  }

  if (pn === '/api/album/subscribe/check') {
    try {
      const info = await requireLogin(res);
      if (!info) return;
      const ids = String(url.searchParams.get('ids') || url.searchParams.get('id') || '')
        .split(',').map(value => value.trim()).filter(Boolean);
      if (!ids.length) { sendJSON(res, { provider: 'netease', subscribed: {} }); return; }
      const wanted = new Set(ids);
      const found = new Set();
      let offset = 0;
      for (let page = 0; page < 8 && found.size < wanted.size; page++) {
        const result = await album_sublist({ limit: 50, offset, cookie: userCookie, timestamp: Date.now() });
        const body = result.body || result || {};
        const rows = Array.isArray(body.data) ? body.data : (body.albums || []);
        rows.forEach(item => {
          const id = String(item && item.id || '');
          if (wanted.has(id)) found.add(id);
        });
        if (!body.hasMore || rows.length < 50) break;
        offset += rows.length;
      }
      const subscribed = {};
      ids.forEach(id => { subscribed[id] = found.has(id); });
      sendJSON(res, { provider: 'netease', ids, subscribed });
    } catch (err) {
      console.error('[AlbumSubscribeCheck]', err);
      sendJSON(res, { provider: 'netease', subscribed: {}, error: err.message }, 500);
    }
    return;
  }

  if (pn === '/api/playlist/subscribe') {
    try {
      const info = await requireLogin(res);
      if (!info) return;
      const body = req.method === 'POST' ? await readRequestBody(req) : {};
      const id = body.id || body.playlistId || url.searchParams.get('id') || '';
      const subscribed = String(body.subscribed != null ? body.subscribed : (url.searchParams.get('subscribed') || 'true')) !== 'false';
      if (!id) { sendJSON(res, { success: false, error: 'Missing playlist id' }, 400); return; }
      const result = await playlist_subscribe({ id, t: subscribed ? 1 : 0, cookie: userCookie, timestamp: Date.now() });
      const code = normalizeApiCode(result);
      sendJSON(res, { provider: 'netease', id, subscribed, success: code === 200, code, body: result.body || result });
    } catch (err) {
      console.error('[PlaylistSubscribe]', err);
      sendJSON(res, { provider: 'netease', success: false, error: err.message }, 500);
    }
    return;
  }

  if (pn === '/api/song/url') {
    try {
      const sid = url.searchParams.get('id');
      const quality = url.searchParams.get('quality') || '';
      const matchHints = {
        name: url.searchParams.get('name') || '',
        artist: url.searchParams.get('artist') || '',
        artistId: url.searchParams.get('artistId') || '',
        artistIds: url.searchParams.get('artistIds') || '',
        artistNames: url.searchParams.get('artistNames') || '',
        album: url.searchParams.get('album') || '',
        duration: url.searchParams.get('duration') || '',
        excludeIds: url.searchParams.get('excludeIds') || '',
        skipDirect: url.searchParams.get('skipDirect') === '1',
      };
      const loginInfo = await getPlaybackLoginInfo();
      const info = await handleSongUrl(sid, loginInfo, quality, matchHints);
      sendJSON(res, {
        ...info,
        loggedIn: loginInfo.loggedIn,
        vipType: loginInfo.vipType || 0,
        vipLevel: loginInfo.vipLevel || 'none',
        isVip: !!loginInfo.isVip,
        isSvip: !!loginInfo.isSvip,
        vipLabel: loginInfo.vipLabel || '无VIP',
      });
    } catch (err) { console.error('[SongUrl]', err); sendJSON(res, { error: err.message }, 500); }
    return;
  }

  if (pn === '/api/login/cookie') {
    try {
      const body = await readRequestBody(req);
      const raw = body.cookie || body.data || body.text || '';
      const normalized = normalizeCookieHeader(raw);
      const obj = parseCookieString(normalized);
      if (!obj.MUSIC_U) {
        sendJSON(res, { loggedIn: false, error: 'INVALID_NETEASE_COOKIE', message: '网易云 cookie 缺少 MUSIC_U' }, 400);
        return;
      }
      saveCookie(normalized);
      let info = await getLoginInfo();
      if (!info.loggedIn && userCookie) {
        info = {
          loggedIn: true,
          pendingProfile: true,
          nickname: '网易云用户',
          avatar: '',
          vipType: 0,
          vipLevel: 'none',
          isVip: false,
          isSvip: false,
          vipLabel: '无VIP',
        };
      }
      sendJSON(res, { ...info, saved: true, hasCookie: !!userCookie });
    } catch (err) {
      console.error('[LoginCookie]', err);
      sendJSON(res, { loggedIn: false, error: err.message }, 500);
    }
    return;
  }

  // ---------- 登录: QR Key ----------
  // ---------- 播客 DJ 长音频后端离线锁拍 ----------
  if (pn === '/api/podcast/dj-beatmap') {
    try {
      const audioUrl = url.searchParams.get('url');
      const durationSec = Math.max(0, Number(url.searchParams.get('duration') || 0) || 0);
      if (!audioUrl || !/^https?:\/\//i.test(audioUrl)) {
        sendJSON(res, { error: 'Invalid audio url' }, 400);
        return;
      }
      console.log('[PodcastDjBeatmap] start', Math.round(durationSec || 0) + 's');
      const started = Date.now();
      const introSec = Math.max(0, Number(url.searchParams.get('intro') || 0) || 0);
      const map = introSec
        ? await analyzePodcastDjIntro(audioUrl, { durationSec, introSec, userAgent: UA })
        : await analyzePodcastDjStream(audioUrl, { durationSec, userAgent: UA });
      console.log('[PodcastDjBeatmap] done beats:', map.visualBeatCount || 0, 'ms:', Date.now() - started, 'decode:', map.decode || {});
      sendJSON(res, { ok: true, map });
    } catch (err) {
      console.error('[PodcastDjBeatmap]', err);
      sendJSON(res, { ok: false, error: err.message || String(err) }, 500);
    }
    return;
  }

  if (pn === '/api/login/qr/key') {
    try {
      const r = await login_qr_key({ timestamp: Date.now() });
      const key = r.body && r.body.data && r.body.data.unikey;
      sendJSON(res, { key });
    } catch (err) { sendJSON(res, { error: err.message }, 500); }
    return;
  }

  // ---------- 登录: QR 二维码图片 ----------
  if (pn === '/api/login/qr/create') {
    try {
      const key = url.searchParams.get('key');
      const r = await login_qr_create({ key, qrimg: true, timestamp: Date.now() });
      const d = r.body && r.body.data;
      sendJSON(res, { img: d && d.qrimg, url: d && d.qrurl });
    } catch (err) { sendJSON(res, { error: err.message }, 500); }
    return;
  }

  // ---------- 登录: 轮询扫码状态 ----------
  if (pn === '/api/login/qr/check') {
    try {
      const key = url.searchParams.get('key');
      let r = await login_qr_check({ key, noCookie: true, timestamp: Date.now() });
      let body = r.body || {};
      let code = Number(body.code || r.code);
      let msg  = body.message || r.message || '';
      let cookie = readCookieFromResponse(r);
      if (code === 803 && !cookie) {
        try {
          const retry = await login_qr_check({ key, timestamp: Date.now() });
          const retryCookie = readCookieFromResponse(retry);
          if (retryCookie) {
            r = retry;
            body = retry.body || body;
            code = Number(body.code || retry.code || code);
            msg = body.message || retry.message || msg;
            cookie = retryCookie;
          }
        } catch (retryErr) {
          console.warn('[Login] qr cookie retry failed:', retryErr.message);
        }
      }
      // 803 = 授权成功, 802 = 已扫待确认, 801 = 等待扫码, 800 = 二维码过期
      if (code === 803) {
        if (cookie) saveCookie(cookie);
        let info = await getLoginInfo();
        if (!info.loggedIn) {
          const profile = body.profile || (body.data && body.data.profile) || {};
          const account = body.account || (body.data && body.data.account);
          const extra = body.data || body;
          info = normalizeLoginInfo(profile, account, extra);
          if (info.loggedIn) info = await enrichNeteaseLoginInfo(info, profile, account, extra);
        }
        if (!info.loggedIn && cookie) {
          info = {
            loggedIn: true,
            pendingProfile: true,
            nickname: (body.nickname || (body.profile && body.profile.nickname) || '网易云用户'),
            avatar: body.avatarUrl || (body.profile && body.profile.avatarUrl) || '',
            vipType: 0,
            vipLevel: 'none',
            isVip: false,
            isSvip: false,
            vipLabel: '无VIP',
          };
        }
        sendJSON(res, { code, message: msg, ...info, hasCookie: !!cookie });
        return;
      }
      sendJSON(res, { code, message: msg, nickname: body.nickname, avatar: body.avatarUrl });
    } catch (err) { sendJSON(res, { error: err.message }, 500); }
    return;
  }

  // ---------- 登录态查询 ----------
  if (pn === '/api/login/status') {
    const info = await getLoginInfo();
    sendJSON(res, info);
    return;
  }

  // ---------- 登出 ----------
  if (pn === '/api/logout') {
    try { await logout({ cookie: userCookie }); } catch (e) {}
    saveCookie('');
    sendJSON(res, { ok: true });
    return;
  }

  // ---------- 用户歌单 ----------
  if (pn === '/api/user/playlists') {
    try {
      const info = await getLoginInfo();
      if (!info.loggedIn || !info.userId) { sendJSON(res, { loggedIn: false, playlists: [] }); return; }
      const requestedLimit = Math.max(0, parseInt(url.searchParams.get('limit') || '0', 10) || 0);
      const requestedOffset = Math.max(0, parseInt(url.searchParams.get('offset') || '0', 10) || 0);
      if (requestedLimit || requestedOffset || url.searchParams.has('paged')) {
        const pageData = await fetchNeteaseUserPlaylistsPage(info.userId, requestedLimit || 48, requestedOffset);
        const pageList = pageData.playlists.map(pl => mapNeteasePlaylistMeta(pl, pl && pl.id));
        sendJSON(res, {
          loggedIn: true,
          userId: info.userId,
          playlists: pageList,
          total: pageData.total,
          offset: pageData.offset,
          limit: pageData.limit,
          nextOffset: pageData.nextOffset,
          hasMore: pageData.hasMore,
          partial: true,
        });
        return;
      }
      const rawPlaylists = await fetchAllNeteaseUserPlaylists(info.userId, requestedLimit);
      const list = rawPlaylists.map(pl => mapNeteasePlaylistMeta(pl, pl && pl.id));
      sendJSON(res, { loggedIn: true, userId: info.userId, playlists: list });
    } catch (err) {
      console.error('[UserPlaylists]', err);
      sendJSON(res, { error: err.message, loggedIn: false, playlists: [] }, 500);
    }
    return;
  }

  // ---------- 红心状态 ----------
  if (pn === '/api/song/like/check') {
    try {
      const info = await requireLogin(res);
      if (!info) return;
      const ids = String(url.searchParams.get('ids') || url.searchParams.get('id') || '')
        .split(',')
        .map(s => s.trim())
        .filter(Boolean);
      if (!ids.length) { sendJSON(res, { error: 'Missing song id', liked: {}, ids: [] }, 400); return; }
      let likedIds = [];
      try {
        if (typeof song_like_check === 'function') {
          const checked = await song_like_check({ ids: JSON.stringify(ids.map(Number).filter(Boolean)), cookie: userCookie, timestamp: Date.now() });
          const data = (checked.body && (checked.body.data || checked.body.ids)) || checked.body || {};
          if (Array.isArray(data)) likedIds = data.map(String);
          else if (data && typeof data === 'object') {
            ids.forEach(id => {
              if (data[id] || data[String(id)] || data[Number(id)]) likedIds.push(String(id));
            });
          }
        }
      } catch (e) {
        console.warn('[LikeCheck] direct check failed:', e.message);
      }
      if (!likedIds.length) {
        const r = await likelist({ uid: info.userId, cookie: userCookie, timestamp: Date.now() });
        likedIds = ((r.body && r.body.ids) || []).map(String);
      }
      const set = new Set(likedIds);
      const liked = {};
      ids.forEach(id => { liked[id] = set.has(String(id)); });
      sendJSON(res, { loggedIn: true, ids, liked });
    } catch (err) {
      console.error('[LikeCheck]', err);
      sendJSON(res, { error: err.message }, 500);
    }
    return;
  }

  // ---------- 红心/取消红心 ----------
  if (pn === '/api/song/like') {
    try {
      const info = await requireLogin(res);
      if (!info) return;
      const body = req.method === 'POST' ? await readRequestBody(req) : {};
      const id = body.id || url.searchParams.get('id');
      const nextLike = String(body.like != null ? body.like : (url.searchParams.get('like') || 'true')) !== 'false';
      if (!id) { sendJSON(res, { error: 'Missing song id' }, 400); return; }
      const r = await like_song({ id, like: String(nextLike), cookie: userCookie, timestamp: Date.now() });
      const code = (r.body && r.body.code) || r.code || 200;
      sendJSON(res, { loggedIn: true, id, liked: nextLike, code, body: r.body || r });
    } catch (err) {
      console.error('[Like]', err);
      sendJSON(res, { error: err.message }, 500);
    }
    return;
  }

  // ---------- 创建歌单 ----------
  if (pn === '/api/playlist/create') {
    try {
      const info = await requireLogin(res);
      if (!info) return;
      const body = req.method === 'POST' ? await readRequestBody(req) : {};
      const name = String(body.name || url.searchParams.get('name') || '').trim();
      const privacy = String(body.privacy || url.searchParams.get('privacy') || '0');
      if (!name) { sendJSON(res, { error: 'Missing playlist name' }, 400); return; }
      const r = await playlist_create({ name, privacy, cookie: userCookie, timestamp: Date.now() });
      const created = (r.body && (r.body.playlist || r.body.data)) || {};
      sendJSON(res, { loggedIn: true, playlist: created, body: r.body || r });
    } catch (err) {
      console.error('[PlaylistCreate]', err);
      sendJSON(res, { error: err.message }, 500);
    }
    return;
  }

  // ---------- 收藏歌曲到歌单 ----------
  if (pn === '/api/playlist/add-song') {
    try {
      const info = await requireLogin(res);
      if (!info) return;
      const body = req.method === 'POST' ? await readRequestBody(req) : {};
      const pid = body.pid || url.searchParams.get('pid');
      const id = body.id || body.ids || url.searchParams.get('id') || url.searchParams.get('ids');
      if (!pid || !id) { sendJSON(res, { error: 'Missing playlist id or song id' }, 400); return; }
      const attempts = [];
      let finalBody = null;
      let finalCode = 0;
      let finalMessage = '';
      let success = false;

      const primary = await playlist_tracks({ op: 'add', pid, tracks: String(id), cookie: userCookie, timestamp: Date.now() });
      finalBody = primary.body || primary;
      finalCode = normalizeApiCode(primary);
      finalMessage = normalizeApiMessage(primary);
      success = finalCode === 200 && !(finalBody && finalBody.error);
      attempts.push({ api: 'playlist_tracks', code: finalCode, message: finalMessage, body: finalBody });

      if (!success && typeof playlist_track_add === 'function') {
        try {
          const fallback = await playlist_track_add({ pid, ids: String(id), cookie: userCookie, timestamp: Date.now() });
          finalBody = fallback.body || fallback;
          finalCode = normalizeApiCode(fallback);
          finalMessage = normalizeApiMessage(fallback);
          success = finalCode === 200 && !(finalBody && finalBody.error);
          attempts.push({ api: 'playlist_track_add', code: finalCode, message: finalMessage, body: finalBody });
        } catch (fallbackErr) {
          const errBody = fallbackErr.body || fallbackErr.response || {};
          finalBody = errBody;
          finalCode = normalizeApiCode(errBody);
          finalMessage = normalizeApiMessage(errBody) || fallbackErr.message || '';
          attempts.push({ api: 'playlist_track_add', code: finalCode, message: finalMessage, body: errBody });
        }
      }

      if (!success) {
        sendJSON(res, { loggedIn: true, pid, id, success: false, code: finalCode, error: finalMessage || 'PLAYLIST_ADD_FAILED', attempts }, finalCode === 401 ? 401 : 409);
        return;
      }
      invalidateNeteasePlaylistTrackIndex(pid);
      sendJSON(res, { loggedIn: true, pid, id, success: true, code: finalCode, body: finalBody, attempts });
    } catch (err) {
      console.error('[PlaylistAddSong]', err);
      sendJSON(res, { error: err.message }, 500);
    }
    return;
  }

  // ---------- 歌词 ----------
  function lyricNodeText(body, key) {
    return body && body[key] && typeof body[key].lyric === 'string' ? body[key].lyric : '';
  }

  function lyricBodyHasPrimary(body) {
    return !!(lyricNodeText(body, 'lrc') || lyricNodeText(body, 'yrc'));
  }

  function lyricBodyHasTranslation(body) {
    return !!(lyricNodeText(body, 'tlyric') || lyricNodeText(body, 'ytlrc'));
  }

  function mergeLyricBodies(primary, fallback) {
    const merged = Object.assign({}, fallback || {}, primary || {});
    ['lrc', 'tlyric', 'yrc', 'ytlrc', 'romalrc', 'yromalrc', 'klyric'].forEach((key) => {
      if (!lyricNodeText(merged, key) && fallback && fallback[key]) merged[key] = fallback[key];
    });
    return merged;
  }

  if (pn === '/api/lyric') {
    try {
      const id = url.searchParams.get('id');
      if (!id) { sendJSON(res, { error: 'Missing song id', lyric: '' }, 400); return; }
      let body = {};
      let source = 'lyric';
      try {
        if (typeof lyric_new === 'function') {
          const nr = await lyric_new({ id, cookie: userCookie, timestamp: Date.now() });
          body = nr.body || {};
          source = 'lyric_new';
        }
      } catch (errNew) {
        console.warn('[LyricNew]', errNew.message);
      }
      if (!lyricBodyHasPrimary(body) || !lyricBodyHasTranslation(body)) {
        const r = await lyric({ id, cookie: userCookie, timestamp: Date.now() });
        body = mergeLyricBodies(body, r.body || {});
        source = source === 'lyric_new' ? 'lyric_new+lyric' : 'lyric';
      }
      sendJSON(res, {
        lyric: (body.lrc && body.lrc.lyric) || '',
        tlyric: (body.tlyric && body.tlyric.lyric) || '',
        yrc: (body.yrc && body.yrc.lyric) || '',
        ytlrc: (body.ytlrc && body.ytlrc.lyric) || '',
        romalrc: (body.romalrc && body.romalrc.lyric) || '',
        yromalrc: (body.yromalrc && body.yromalrc.lyric) || '',
        source,
      });
    } catch (err) {
      console.error('[Lyric]', err);
      sendJSON(res, { error: err.message, lyric: '' }, 500);
    }
    return;
  }

  // ---------- 歌曲评论 ----------
  if (pn === '/api/song/comments') {
    try {
      const requestBody = req.method === 'POST' ? await readRequestBody(req) : {};
      const id = requestBody.id || url.searchParams.get('id');
      if (req.method === 'POST') {
        const info = await requireLogin(res);
        if (!info) return;
        const content = String(requestBody.content || requestBody.text || '').trim();
        if (!id || !content) { sendJSON(res, { created: false, error: 'Missing song id or comment content' }, 400); return; }
        const result = await comment({
          t: requestBody.replyTo ? 2 : 1,
          type: 0,
          id,
          commentId: requestBody.replyTo || '',
          content,
          cookie: userCookie,
          timestamp: Date.now(),
        });
        const code = normalizeApiCode(result);
        sendJSON(res, { provider: 'netease', id, created: code === 200, success: code === 200, code, body: result.body || result });
        return;
      }
      const limit = Math.max(6, Math.min(50, parseInt(url.searchParams.get('limit') || '20', 10) || 20));
      const offset = Math.max(0, parseInt(url.searchParams.get('offset') || '0', 10) || 0);
      if (!id) { sendJSON(res, { error: 'Missing song id', comments: [] }, 400); return; }
      const r = await comment_music({ id, limit, offset, cookie: userCookie, timestamp: Date.now() });
      const body = r.body || r || {};
      const raw = body.hotComments && offset === 0 ? body.hotComments : (body.comments || []);
      const comments = (raw || []).map(c => ({
        id: c.commentId,
        content: c.content || '',
        likedCount: c.likedCount || 0,
        time: c.time || 0,
        user: c.user ? { id: c.user.userId, nickname: c.user.nickname || '', avatar: c.user.avatarUrl || '' } : null,
      })).filter(c => c.content);
      sendJSON(res, { id, total: body.total || 0, comments, hot: !!(body.hotComments && offset === 0), body });
    } catch (err) {
      console.error('[SongComments]', err);
      sendJSON(res, { error: err.message, comments: [] }, 500);
    }
    return;
  }

  if (pn === '/api/song/comments/like') {
    try {
      const info = await requireLogin(res);
      if (!info) return;
      const body = req.method === 'POST' ? await readRequestBody(req) : {};
      const id = body.id || url.searchParams.get('id') || '';
      const cid = body.commentId || body.cid || url.searchParams.get('commentId') || '';
      const liked = String(body.liked != null ? body.liked : (url.searchParams.get('liked') || 'true')) !== 'false';
      if (!id || !cid) { sendJSON(res, { success: false, error: 'Missing song id or comment id' }, 400); return; }
      const result = await comment_like({ type: 0, id, cid, t: liked ? 1 : 0, cookie: userCookie, timestamp: Date.now() });
      const code = normalizeApiCode(result);
      sendJSON(res, { provider: 'netease', id, commentId: cid, liked, success: code === 200, code, body: result.body || result });
    } catch (err) {
      console.error('[SongCommentLike]', err);
      sendJSON(res, { provider: 'netease', success: false, error: err.message }, 500);
    }
    return;
  }

  // ---------- 歌手主页 / 热门歌曲 ----------
  if (pn === '/api/artist/detail') {
    try {
      const id = url.searchParams.get('id');
      const limit = Math.max(10, Math.min(80, parseInt(url.searchParams.get('limit') || '30', 10) || 30));
      if (!id) { sendJSON(res, { error: 'Missing artist id', songs: [] }, 400); return; }
      let detailBody = {};
      try {
        const detail = await artist_detail({ id, cookie: userCookie, timestamp: Date.now() });
        detailBody = detail.body || detail || {};
      } catch (e) {
        console.warn('[ArtistDetail] detail failed:', e.message);
      }
      let rawSongs = [];
      try {
        const list = await artist_songs({ id, order: 'hot', limit, offset: 0, cookie: userCookie, timestamp: Date.now() });
        const b = list.body || list || {};
        rawSongs = (b.songs || (b.data && b.data.songs) || []);
      } catch (e) {
        console.warn('[ArtistSongs] hot failed:', e.message);
      }
      if (!rawSongs.length) {
        const top = await artist_top_song({ id, cookie: userCookie, timestamp: Date.now() });
        const b = top.body || top || {};
        rawSongs = b.songs || [];
      }
      const artist = detailBody.artist || (detailBody.data && (detailBody.data.artist || detailBody.data)) || {};
      const songs = rawSongs.map(mapSongRecord).filter(s => s.id).slice(0, limit);
      sendJSON(res, {
        id,
        artist: {
          id: artist.id || id,
          name: artist.name || artist.artistName || '',
          avatar: artist.avatar || artist.cover || artist.picUrl || artist.img1v1Url || '',
          brief: artist.briefDesc || artist.description || artist.desc || '',
          musicSize: artist.musicSize || artist.songSize || 0,
          albumSize: artist.albumSize || 0,
        },
        songs,
        body: detailBody,
      });
    } catch (err) {
      console.error('[ArtistDetail]', err);
      sendJSON(res, { error: err.message, songs: [] }, 500);
    }
    return;
  }

  // ---------- 歌单曲目详情 ----------
  // 网易云专辑曲目（只读）。
  // 音乐资料库列表里的网易云专辑 id 形如 "ne:<albumId>"，详情页据此取曲目。
  // 曲目字段经适配层转成资料库 schema，与 Apple 的 /tracks 同形。
  // **注意**：这里给的是该专辑在网易云的曲目表，不等于"已保存到资料库的曲目" ——
  // 本源的资料库概念就是"收藏/喜欢"，专辑曲目按目录给出，这是如实反映源的行为。
  if (pn === '/api/netease/library/album/tracks') {
    try {
      const rawId = String(url.searchParams.get('id') || '');
      const albumId = rawId.replace(/^ne:/, '').trim();
      if (!albumId) { sendJSON(res, { error: 'MISSING_ALBUM_ID', tracks: [] }, 400); return; }
      const cookie = typeof userCookie === 'string' ? userCookie : '';
      const res2 = await album({ id: albumId, cookie, timestamp: Date.now() });
      const body = (res2 && res2.body) || {};
      const albumObj = body.album || {};
      const rawSongs = Array.isArray(body.songs) ? body.songs : [];
      const mapped = rawSongs.map(mapSongRecord).filter(t => t.id);
      const allTracks = neteaseLibrary.toLibrarySongs(mapped);
      // 只显示**已收藏的曲目** —— 与 Apple 资料库同一语义（Apple 侧也只显示已保存的歌曲）。
      // 已收藏集合由调用方（索引接口）给出，避免每打开一张专辑就重扫整个个人库。
      const savedParam = String(url.searchParams.get('savedIds') || '');
      let savedIds = savedParam ? new Set(savedParam.split(',').filter(Boolean)) : null;
      if (!savedIds) {
        try {
          const info3 = await getLoginInfo();
          if (info3 && info3.userId) savedIds = recallNeteaseSavedSongs(info3.userId);
        } catch (_) { savedIds = null; }
      }
      // 只保留确实进了个人库的曲目
      const tracks = savedIds
        ? allTracks.filter(function (t) { return savedIds.has(String(t.sourceSongId)); })
        : allTracks;
      sendJSON(res, {
        ok: true,
        provider: 'netease',
        albumTotal: allTracks.length,
        savedTotal: tracks.length,
        album: {
          id: 'ne:' + albumId,
          name: albumObj.name || '',
          artist: (albumObj.artist && albumObj.artist.name) || '',
          cover: albumObj.picUrl || '',
          // 发行日期：网易云 album 对象里有 publishTime，但那是**毫秒时间戳**，
          // 与资料库的 YYYY-MM-DD 语义不同；没有把握就不转，留空。
          releaseDate: '',
          // 网易云专辑简介（实测 description 有内容、briefDesc 多为空）。
          // 详情页已有简介区块并会读取该字段，有值就自动显示、为空则整块隐藏。
          description: String(albumObj.description || '').trim(),
        },
        tracks: tracks,
        total: Number(body.album && body.album.size) || tracks.length,
      });
    } catch (err) {
      console.error('[NeteaseAlbumTracks]', err);
      sendJSON(res, { error: err.message, provider: 'netease', tracks: [] }, 500);
    }
    return;
  }

  // 从个人库聚出「按专辑Id」的曲目（艺人详情与专辑过滤共用）。
  // 与 Apple 资料库同一语义：**只含确实收藏了的曲目**。
  // 个人库曲目的缓存：声明在**模块级**（见文件上方「资料库聚合缓存」区）。
  // 曾经声明在这里 —— 请求处理函数体内，每个请求都会重建，TTL 从未生效。

  async function collectNeteaseLibrarySongs(uid) {
    const key = String(uid || '');
    const hit = neteaseLibrarySongsCache.get(key);
    if (hit && Date.now() - hit.at < NETEASE_LIB_TTL_MS) return hit.value;
    const value = await collectNeteaseLibrarySongsUncached(uid);
    neteaseLibrarySongsCache.set(key, { at: Date.now(), value: value });
    return value;
  }

  async function collectNeteaseLibrarySongsUncached(uid) {
    const pls = await fetchAllNeteaseUserPlaylists(uid, 0);
    const seen = new Set();
    const songs = [];
    for (const pl of pls) {
      const d = await fetchAllNeteasePlaylistTracks(String(pl.id));
      for (const one of neteaseLibrary.toLibrarySongs(((d && d.rawTracks) || []).map(mapSongRecord))) {
        if (seen.has(one.sourceSongId)) continue;
        seen.add(one.sourceSongId);
        songs.push(one);
      }
    }
    // playlists 一并返回：索引端点要用它，之前那边又单独打了一次网易云（实测 0.3–0.6s）。
    return { songs: songs, ids: seen, playlists: pls };
  }

  // 网易云资料库艺人详情（只读）。与 /api/apple/library/artist/detail 同形。
  // 只展示**个人库里确实有的**作品 —— 与 Apple 侧同一条规则。
  if (pn === '/api/netease/library/artist/detail') {
    try {
      const aid = String(url.searchParams.get('id') || '').replace(/^ne:/, '').trim();
      if (!aid) { sendJSON(res, { ok: false, error: 'MISSING_ARTIST_ID' }, 400); return; }
      const info5 = await getLoginInfo();
      if (!info5.loggedIn || !info5.userId) { sendJSON(res, { ok: false, error: 'NOT_LOGGED_IN' }, 400); return; }
      const cookie5 = typeof userCookie === 'string' ? userCookie : '';
      // 艺人元数据（头像/简介）
      // **必须走缓存**：无缓存时每次打开艺人页都要重新请求简介 + 详情，实测 5.7s。
      let name = String(url.searchParams.get('name') || '');
      let image = '';
      let genres = [];
      let bio = null;
      const cachedMeta5 = artistMetaCache.get('netease-meta', aid);
      if (cachedMeta5) {
        if (cachedMeta5.name) name = cachedMeta5.name;
        image = String(cachedMeta5.image || '');
        if (cachedMeta5.bio) bio = cachedMeta5.bio;
        if (Array.isArray(cachedMeta5.genres)) genres = cachedMeta5.genres;
      } else {
        // 一次调用同时拿头像与简介 —— 不重复请求同一个 artist_detail。
        try {
          const bioRes = await fetchNeteaseBioById(aid);
          if (bioRes && bioRes.ok && bioRes.data) {
            bio = {
              extract: bioRes.data.extract,
              title: bioRes.data.title || '',
              url: bioRes.data.url || '',
              description: '',
              lang: bioRes.data.lang || 'zh',
              source: bioRes.data.source || '网易云音乐',
            };
            if (bioRes.data.title) name = name || bioRes.data.title;
          }
        } catch (_) { bio = null; }
        try {
          const ad = await artist_detail({ id: aid, cookie: cookie5, timestamp: Date.now() });
          const ab = (ad && ad.body) || {};
          const av = ab.artist || (ab.data && ab.data.artist) || {};
          if (av.name) name = av.name;
          const raw = String(av.avatar || av.picUrl || av.img1v1Url || '').trim();
          if (raw) image = raw.replace(/^http:/i, 'https:');
        } catch (_) { /* 取不到就留空，由前端用首字母占位 */ }
        // 两个请求都成功（含「确认没有简介/头像」）才写缓存
        artistMetaCache.set('netease-meta', aid, { name: name, image: image, bio: bio, genres: genres });
        artistMetaCache.flush();
      }
      // 个人库里该艺人的曲目
      const lib = await collectNeteaseLibrarySongs(info5.userId);
      const mine = lib.songs.filter(function (sg) {
        if (String(sg.artistId || '') === aid) return true;
        return (sg.artists || []).some(function (a) { return String(a && a.id) === aid; });
      });
      // 按专辑归并成「发行」
      const byAlbum = new Map();
      mine.forEach(function (sg) {
        const key = String(sg.albumId || '');
        if (!key) return;
        if (!byAlbum.has(key)) byAlbum.set(key, { id: key, name: sg.albumName || '未命名专辑', cover: sg.cover || '', songs: [] });
        const rec = byAlbum.get(key);
        rec.songs.push(sg);
        if (!rec.cover && sg.cover) rec.cover = sg.cover;
      });
      const releases = Array.from(byAlbum.values()).map(function (r) {
        return {
          libraryAlbumId: 'ne:' + r.id,
          name: r.name,
          cover: r.cover,
          // 发行日期留空：没有可靠来源就不填
          releaseDate: '',
          songCount: r.songs.length,
          type: 'album',
        };
      });
      sendJSON(res, {
        ok: true,
        provider: 'netease',
        artistId: 'ne:' + aid,
        name: name,
        genres: genres,
        image: image,
        hasImage: !!image,
        imageRule: image ? 'netease-avatar' : '',
        // 简介来源如实标注（网易云音乐），与 Apple 侧的维基简介同一形状
        wiki: bio,
        wikiLang: bio ? (bio.lang || 'zh') : '',
        songTotal: mine.length,
        releaseTotal: releases.length,
        sections: { album: releases, single: [], ep: [], unknown: [] },
      });
    } catch (err) {
      console.error('[NeteaseArtistDetail]', err);
      sendJSON(res, { ok: false, error: err.message, provider: 'netease' }, 500);
    }
    return;
  }

  // 酷狗个人库曲目聚合（带缓存）。三个端点共用，避免各自重扫一遍歌单。
  // 缓存声明在模块级（见文件上方「资料库聚合缓存」区）。

  async function collectKugouLibrary(kgCookie) {
    const key = String(kgCookie || '').slice(-24);
    const hit = kugouLibraryCache.get(key);
    if (hit && Date.now() - hit.at < KUGOU_LIB_TTL_MS) return hit.value;
    const pRes = await handleKugouUserPlaylists(kgCookie);
    const rawPls = (pRes && (pRes.playlists || pRes.data)) || [];
    const seen = new Set();
    const songs = [];
    for (const pl of rawPls) {
      let tRes = null;
      try { tRes = await handleKugouPlaylistTracks(String(pl.id), kgCookie, {}); } catch (_) { tRes = null; }
      const raw = (tRes && (tRes.tracks || tRes.songs || tRes.data)) || [];
      for (const one of kugouLibrary.toLibrarySongs(raw)) {
        if (seen.has(one.librarySongId)) continue;
        seen.add(one.librarySongId);
        songs.push(one);
      }
    }
    const value = { rawPlaylists: rawPls, songs: songs, ids: seen };
    kugouLibraryCache.set(key, { at: Date.now(), value: value });
    return value;
  }

  // 汽水个人库曲目聚合（带缓存）。
  // 个人库 = **自己的**歌单曲目（owned）；「汽水推荐 / 最近播放」是系统 virtual 条目，不算收藏。
  // 缓存声明在模块级（见文件上方「资料库聚合缓存」区）。

  // 汽水的歌单曲目端点**每页硬上限 50 首**（limit 被 clamp 到 50），必须翻页取全。
  // 实测「李601喜欢的音乐」声明 131 首，只取第一页会丢 81 首。
  async function fetchAllQishuiPlaylistTracks(pid) {
    const out = [];
    const seen = new Set();
    let offset = 0;
    for (let guard = 0; guard < 40; guard += 1) {
      let page = null;
      try { page = await handleQishuiPlaylistTracks(String(pid), { limit: 50, offset: offset }, qishuiCookie); } catch (_) { page = null; }
      if (!page) break;
      const raw = (page.tracks || page.songs) || [];
      if (!raw.length) break;
      for (const one of qishuiLibrary.toLibrarySongs(raw)) {
        if (seen.has(one.librarySongId)) continue;
        seen.add(one.librarySongId);
        out.push(one);
      }
      const total = Number(page.total) || 0;
      if (total && out.length >= total) break;
      if (!page.hasMore) break;
      const next = Number(page.nextOffset);
      const advance = (Number.isFinite(next) && next > offset) ? next : (offset + raw.length);
      if (advance <= offset) break;      // 不前进就停，避免死循环
      offset = advance;
    }
    return out;
  }

  async function collectQishuiLibrary() {
    const status = getQishuiStatus(qishuiCookie);
    if (!status || !status.loggedIn) return { loggedIn: false, songs: [], rawPlaylists: [] };
    const key = String(status.userId || 'web');
    const hit = qishuiLibraryCache.get(key);
    if (hit && Date.now() - hit.at < QISHUI_LIB_TTL_MS) return hit.value;
    const pRes = await handleQishuiUserPlaylists(qishuiCookie);
    const rawPlaylists = (pRes && pRes.playlists) || [];
    const owned = rawPlaylists.filter(function (pl) {
      const mapped = qishuiLibrary.toLibraryPlaylist(pl);
      // 只收个人库：owned 或 shelfPane==='mine'；系统 virtual 条目（推荐/最近播放）不收
      return mapped && (mapped.owned || String(pl.shelfPane || '') === 'mine');
    });
    const seen = new Set();
    const songs = [];
    for (const pl of owned) {
      for (const one of await fetchAllQishuiPlaylistTracks(pl.id)) {
        if (seen.has(one.librarySongId)) continue;
        seen.add(one.librarySongId);
        songs.push(one);
      }
    }
    const value = { loggedIn: true, userId: status.userId, rawPlaylists: owned, songs: songs, ids: seen };
    qishuiLibraryCache.set(key, { at: Date.now(), value: value });
    return value;
  }

  // 汽水 → 音乐资料库（只读）。
  if (pn === '/api/qishui/library/index') {
    try {
      const lib = await collectQishuiLibrary();
      if (!lib.loggedIn) {
        sendJSON(res, { ok: false, error: 'NOT_LOGGED_IN', provider: 'qishui', albums: [], playlists: [], songs: 0 });
        return;
      }
      const playlists = lib.rawPlaylists.map(pl => qishuiLibrary.toLibraryPlaylist(pl)).filter(Boolean);
      const songs = lib.songs;
      const albums = qishuiLibrary.albumsFromSongs(songs).map(qishuiLibrary.toAppleShapedAlbumCard).filter(Boolean);
      sendJSON(res, {
        ok: true,
        provider: 'qishui',
        userId: lib.userId,
        playlists: playlists,
        songs: songs.length,
        savedSongIds: Array.from(lib.ids),
        albums: albums,
        counts: { playlists: playlists.length, songs: songs.length, albums: albums.length },
      });
    } catch (err) {
      console.error('[QishuiLibraryIndex]', err);
      sendJSON(res, { ok: false, error: err.message, provider: 'qishui', albums: [], playlists: [], songs: 0 }, 500);
    }
    return;
  }

  // 汽水歌单曲目（只读）
  if (pn === '/api/qishui/library/playlist/tracks') {
    try {
      const pid = String(url.searchParams.get('id') || '').replace(/^qs:/, '').trim();
      if (!pid) { sendJSON(res, { ok: false, error: 'MISSING_PLAYLIST_ID', tracks: [] }, 400); return; }
      // 翻页取全（每页硬上限 50）
      const tracks = await fetchAllQishuiPlaylistTracks(pid);
      let plName = '';
      let declared = 0;
      try {
        const head = await handleQishuiPlaylistTracks(pid, { limit: 1, offset: 0 }, qishuiCookie);
        plName = (head && head.playlist && head.playlist.name) || '';
        declared = Number(head && head.total) || 0;
      } catch (_) { /* 拿不到名称就不填 */ }
      sendJSON(res, {
        ok: true,
        provider: 'qishui',
        playlist: { id: 'qs:' + pid, name: plName, trackCount: tracks.length },
        tracks: tracks,
        total: declared || tracks.length,
        // 取回的比声明的少才是真的截断，如实标注
        truncated: declared > 0 && tracks.length < declared,
      });
    } catch (err) {
      console.error('[QishuiPlaylistTracksLib]', err);
      sendJSON(res, { ok: false, error: err.message, provider: 'qishui', tracks: [] }, 500);
    }
    return;
  }

  // 汽水专辑曲目（只读）。汽水没有专辑详情接口，专辑曲目取自已收藏曲目里属于该专辑的。
  if (pn === '/api/qishui/library/album/tracks') {
    try {
      const slug = String(url.searchParams.get('id') || '').replace(/^qs:/, '').trim();
      if (!slug) { sendJSON(res, { error: 'MISSING_ALBUM_ID', tracks: [] }, 400); return; }
      const lib2 = await collectQishuiLibrary();
      const mine = (lib2.songs || []).filter(function (sg) { return String(sg.albumId) === slug; });
      sendJSON(res, {
        ok: true,
        provider: 'qishui',
        album: {
          id: 'qs:' + slug,
          name: mine.length ? mine[0].albumName : '',
          artist: mine.length ? mine[0].artist : '',
          cover: mine.length ? mine[0].cover : '',
          // 汽水不给发行日期，也没有专辑简介 -> 都留空，界面整块隐藏
          releaseDate: '',
          description: '',
        },
        tracks: mine,
        albumTotal: mine.length,
        savedTotal: mine.length,
        total: mine.length,
      });
    } catch (err) {
      console.error('[QishuiAlbumTracksLib]', err);
      sendJSON(res, { error: err.message, provider: 'qishui', tracks: [] }, 500);
    }
    return;
  }

  // 汽水**不提供艺人头像**（无艺人详情接口，曲目的 artists 只有 id/name/mid，实测）。
  // 按你说的做法：拿艺人名到其它已接入源去补。
  //   1) QQ：走已验证的 /api/qq/search 拿 songs[].artists[].mid，再 /api/qq/artist/detail 取头像
  //   2) 网易云：QQ 找不到时，用网易云资料库艺人里同名且有头像的直接取
  // 重要：**只用它做头像**，不参与艺人身份判定（那会把不同源的艺人混为一谈）。
  async function neteaseArtistIndex() {
    if (neteaseArtistIndexCache.map && Date.now() - neteaseArtistIndexCache.at < 30 * 60 * 1000) {
      return neteaseArtistIndexCache.map;
    }
    const map = new Map();
    try {
      const nr = await fetchJsonLocal('/api/netease/library/artists?enrich=0');
      ((nr && nr.artists) || []).forEach(function (a) {
        if (a && a.hasImage && a.image && a.name) map.set(String(a.name).trim().toLowerCase(), a.image);
      });
    } catch (_) { /* 拿不到就空表 */ }
    neteaseArtistIndexCache = { at: Date.now(), map: map };
    return map;
  }

  async function fetchJsonLocal(pathAndQuery) {
    // 用模块级 PORT 常量，与 server.listen 保持一致
  const r = await fetch('http://127.0.0.1:' + PORT + pathAndQuery);
    if (!r.ok) return null;
    try { return await r.json(); } catch (_) { return null; }
  }

  async function resolveQishuiArtistAvatar(name) {
  const key = String(name || '').trim().toLowerCase();
    if (!key) return { image: '', from: '' };
    const hit = qishuiArtistAvatarCache.get(key);
    if (hit && Date.now() - hit.at < QISHUI_AVATAR_TTL_MS) return hit.value;
    const norm = function (v) { return String(v || '').trim().toLowerCase(); };
    let out = { image: '', from: '' };
    // 1) QQ
    try {
      const sr = await fetchJsonLocal('/api/qq/search?limit=10&keywords=' + encodeURIComponent(name));
      const songs = (sr && sr.songs) || [];
      let mid = '';
      for (const sg of songs) {
        const hitA = (sg.artists || []).find(function (a) { return a && a.mid && norm(a.name) === key; });
        if (hitA) { mid = hitA.mid; break; }
      }
      if (mid) {
        const d = await fetchJsonLocal('/api/qq/artist/detail?limit=10&mid=' + encodeURIComponent(mid));
        const av = (d && d.artist && d.artist.avatar) || '';
        if (av) out = { image: String(av).replace(/^http:/i, 'https:'), from: 'qq' };
      }
    } catch (_) { /* 继续下一个源 */ }
    // 2) 网易云：用**进程内缓存过的**名单查同名且有头像的艺人。
    // 直接每次拉全量列表的话，每位汽水艺人都会打一次几百条的接口（实测 12 位要 21.9 秒）。
    if (!out.image) {
      try {
        const idx = await neteaseArtistIndex();
        const img = idx.get(key);
        if (img) out = { image: String(img).replace(/^http:/i, 'https:'), from: 'netease' };
      } catch (_) { /* 拿不到就算了 */ }
    }
    qishuiArtistAvatarCache.set(key, { at: Date.now(), value: out });
    return out;
  }

  // 汽水资料库艺人（只读）
  if (pn === '/api/qishui/library/artists') {
    try {
      const lib3 = await collectQishuiLibrary();
      if (!lib3.loggedIn) {
        sendJSON(res, { ok: false, error: 'NOT_LOGGED_IN', provider: 'qishui', artists: [], total: 0 });
        return;
      }
      const artists = qishuiLibrary.artistsFromSongs(lib3.songs);
      // 汽水自己不给艺人头像 -> 按名字到其它已接入源补（只用于显示，不参与身份判定）
      // 结果整体缓存：跨源按名查头像较慢（QQ 搜索每艺人约 0.6 秒），
      // 但头像基本不变 —— 首次构建后重用，避免每次打开艺人都重跑。
      const cacheKey = String(lib3.userId || 'web');
      const cached = String(url.searchParams.get('refresh') || '') === '1'
        ? null : qishuiArtistsResultCache.get(cacheKey);
      if (cached) {
        sendJSON(res, Object.assign({}, cached, { fromCache: true }));
        return;
      }
      // 磁盘缓存：跨进程复用。没有它，每次启动都要跨源按名重查 205 位艺人头像，
      // 实测 18.5s。
      const diskHit3 = String(url.searchParams.get('refresh') || '') === '1'
        ? null
        : artistMetaCache.get('qishui-artists', cacheKey, 30 * 60 * 1000);
      if (diskHit3 && Array.isArray(diskHit3.artists)) {
        qishuiArtistsResultCache.set(cacheKey, diskHit3);
        sendJSON(res, Object.assign({}, diskHit3, { fromCache: true }));
        return;
      }
      const ENRICH = Math.min(artists.length, Math.max(0, parseInt(url.searchParams.get('enrich') || String(artists.length), 10) || artists.length));
      const CONC = 12;   // 跨源查询是 IO 等待，适当提高并发；有整体缓存兜底
      let cursor = 0;
      async function enrichQishuiAvatars() {
        while (cursor < ENRICH) {
          const idx = cursor; cursor += 1;
          const a = artists[idx];
          if (!a || a.hasImage) continue;
          // 单个头像也落盘：结果缓存过期后重建时，不必再跨源按名重查 205 位艺人。
          const avKey3 = String(a.artistId || a.name || '');
          if (!avKey3) continue;
          const hitAv3 = artistMetaCache.get('qishui-avatar', avKey3);
          if (hitAv3) {
            if (hitAv3.image) {
              a.image = hitAv3.image;
              a.hasImage = true;
              a.imageRule = 'avatar-from-' + (hitAv3.from || 'cache');
              a.imageFrom = hitAv3.from || '';
            }
            continue;
          }
          let gotImg3 = '';
          let gotFrom3 = '';
          try {
            const got = await resolveQishuiArtistAvatar(a.name);
            if (got && got.image) {
              gotImg3 = got.image;
              gotFrom3 = got.from || '';
              a.image = gotImg3;
              a.hasImage = true;
              // 如实标注头像来源：不是汽水自己给的
              a.imageRule = 'avatar-from-' + gotFrom3;
              a.imageFrom = gotFrom3;
            }
          } catch (_) { continue; }   // 失败不写缓存，下次重试
          artistMetaCache.set('qishui-avatar', avKey3, { image: gotImg3, from: gotFrom3 });
        }
      }
      const wsA = [];
      for (let i = 0; i < Math.min(CONC, ENRICH); i += 1) wsA.push(enrichQishuiAvatars());
      await Promise.all(wsA);
      const payload = {
        ok: true,
        provider: 'qishui',
        artists: artists,
        total: artists.length,
        withImage: artists.filter(function (x) { return x.hasImage; }).length,
        songTotal: lib3.songs.length,
        imageNote: '汽水音乐未提供艺人头像接口；头像按艺人名从其它已接入源补齐（仅用于显示）',
      };
      qishuiArtistsResultCache.set(cacheKey, payload);
      artistMetaCache.set('qishui-artists', cacheKey, payload);
      artistMetaCache.flush();
      sendJSON(res, Object.assign({}, payload, { fromCache: false }));
    } catch (err) {
      console.error('[QishuiLibraryArtists]', err);
      sendJSON(res, { ok: false, error: err.message, provider: 'qishui', artists: [], total: 0 }, 500);
    }
    return;
  }

  // 汽水艺人详情（只读）。作品只含个人库里确实有的。
  if (pn === '/api/qishui/library/artist/detail') {
    try {
      const aid = String(url.searchParams.get('id') || '').replace(/^qs:/, '').trim();
      if (!aid) { sendJSON(res, { ok: false, error: 'MISSING_ARTIST_ID' }, 400); return; }
      const lib4 = await collectQishuiLibrary();
      const mine = (lib4.songs || []).filter(function (sg) {
        if (String(sg.artistId || '') === aid) return true;
        return (sg.artists || []).some(function (a) { return String(a && a.id) === aid; });
      });
      const byAlbum = new Map();
      mine.forEach(function (sg) {
        const key = String(sg.albumId || '');
        if (!key) return;
        if (!byAlbum.has(key)) byAlbum.set(key, { id: key, name: sg.albumName || '未命名专辑', cover: sg.cover || '', songs: [] });
        const rec = byAlbum.get(key);
        rec.songs.push(sg);
        if (!rec.cover && sg.cover) rec.cover = sg.cover;
      });
      const releases = Array.from(byAlbum.values()).map(function (r) {
        return {
          libraryAlbumId: 'qs:' + r.id,
          name: r.name,
          cover: r.cover,
          releaseDate: '',
          songCount: r.songs.length,
          type: 'album',
        };
      });
      let qsName = String(url.searchParams.get('name') || '');
      if (!qsName) qsName = (mine[0] && mine[0].artist) || '';
      sendJSON(res, {
        ok: true,
        provider: 'qishui',
        artistId: 'qs:' + aid,
        name: qsName,
        genres: [],
        image: '',
        hasImage: false,
        imageRule: '',
        // 汽水没有艺人简介接口 -> 不编造
        wiki: null,
        wikiLang: '',
        songTotal: mine.length,
        releaseTotal: releases.length,
        sections: { album: releases, single: [], ep: [], unknown: [] },
      });
    } catch (err) {
      console.error('[QishuiArtistDetailLib]', err);
      sendJSON(res, { ok: false, error: err.message, provider: 'qishui' }, 500);
    }
    return;
  }

  // QQ 个人库曲目聚合（带缓存）。多个端点共用。
  // 与另两个源同一语义：个人库 = 全部歌单的曲目（去重）。
  // 注意：实测该账号的「我的喜欢」返回 0 首（无错误、非权限问题），
  // 所以这里不把 liked 当唯一来源 —— 有内容的歌单同样算个人库。
  // 缓存声明在模块级（见文件上方「资料库聚合缓存」区）。

  async function collectQQLibrary() {
    const info = await getQQLoginInfo();
    if (!info.loggedIn || !info.userId) return { loggedIn: false, songs: [], rawPlaylists: [] };
    const key = String(info.userId);
    const hit = qqLibraryCache.get(key);
    if (hit && Date.now() - hit.at < QQ_LIB_TTL_MS) return hit.value;
    const pRes = await handleQQUserPlaylists();
    const rawPlaylists = (pRes && pRes.playlists) || [];
    const seen = new Set();
    const songs = [];
    for (const pl of rawPlaylists) {
      if (!pl || !pl.id) continue;
      let tRes = null;
      try { tRes = await handleQQPlaylistTracks(String(pl.id), { limit: '500' }); } catch (_) { tRes = null; }
      const raw = (tRes && (tRes.tracks || tRes.songs)) || [];
      for (const one of qqLibrary.toLibrarySongs(raw)) {
        if (seen.has(one.librarySongId)) continue;
        seen.add(one.librarySongId);
        songs.push(one);
      }
    }
    const value = { loggedIn: true, userId: info.userId, rawPlaylists: rawPlaylists, songs: songs, ids: seen };
    qqLibraryCache.set(key, { at: Date.now(), value: value });
    return value;
  }

  // QQ → 音乐资料库（只读）。与网易云/酷狗端点**同形**，前端切源即可复用。
  if (pn === '/api/qq/library/index') {
    try {
      const lib = await collectQQLibrary();
      if (!lib.loggedIn) {
        sendJSON(res, { ok: false, error: 'NOT_LOGGED_IN', provider: 'qq', albums: [], playlists: [], songs: 0 });
        return;
      }
      const playlists = lib.rawPlaylists.map(pl => qqLibrary.toLibraryPlaylist(pl)).filter(Boolean);
      const songs = lib.songs;
      const albums = qqLibrary.albumsFromSongs(songs).map(qqLibrary.toAppleShapedAlbumCard).filter(Boolean);
      sendJSON(res, {
        ok: true,
        provider: 'qq',
        userId: lib.userId,
        playlists: playlists,
        songs: songs.length,
        savedSongIds: Array.from(lib.ids),
        albums: albums,
        counts: { playlists: playlists.length, songs: songs.length, albums: albums.length },
      });
    } catch (err) {
      console.error('[QQLibraryIndex]', err);
      sendJSON(res, { ok: false, error: err.message, provider: 'qq', albums: [], playlists: [], songs: 0 }, 500);
    }
    return;
  }

  // QQ 歌单曲目（只读）。供歌单详情页使用。
  if (pn === '/api/qq/library/playlist/tracks') {
    try {
      const pid = String(url.searchParams.get('id') || '').replace(/^qq:/, '').trim();
      if (!pid) { sendJSON(res, { ok: false, error: 'MISSING_PLAYLIST_ID', tracks: [] }, 400); return; }
      const tRes = await handleQQPlaylistTracks(pid, { limit: '500' });
      const tracks = qqLibrary.toLibrarySongs((tRes && (tRes.tracks || tRes.songs)) || []);
      sendJSON(res, {
        ok: true,
        provider: 'qq',
        playlist: { id: 'qq:' + pid, name: (tRes && tRes.playlist && tRes.playlist.name) || '', trackCount: tracks.length },
        tracks: tracks,
        total: Number((tRes && tRes.total) || tracks.length) || tracks.length,
        truncated: !!(tRes && tRes.partial),
      });
    } catch (err) {
      console.error('[QQPlaylistTracksLib]', err);
      sendJSON(res, { ok: false, error: err.message, provider: 'qq', tracks: [] }, 500);
    }
    return;
  }

  // QQ 专辑曲目（只读）。QQ 有真实的专辑端点，可直接取目录全量再按已收藏过滤。
  if (pn === '/api/qq/library/album/tracks') {
    try {
      const amid = String(url.searchParams.get('id') || '').replace(/^qq:/, '').trim();
      if (!amid) { sendJSON(res, { error: 'MISSING_ALBUM_ID', tracks: [] }, 400); return; }
      const aRes = await handleQQAlbumDetail(amid, 120);
      const rawSongs = (aRes && (aRes.songs || aRes.tracks)) || [];
      const allTracks = qqLibrary.toLibrarySongs(rawSongs);
      // 只显示**已收藏的曲目** —— 与另两个源同一规则
      let savedIds = null;
      try {
        const libS = await collectQQLibrary();
        if (libS && libS.loggedIn) savedIds = libS.ids;
      } catch (_) { savedIds = null; }
      const tracks = savedIds
        ? allTracks.filter(function (t) { return savedIds.has(String(t.librarySongId)); })
        : allTracks;
      const a = (aRes && aRes.album) || {};
      // 专辑简介是独立接口（主接口为了响应速度不返回大文本）
      let qqAlbumDesc = '';
      try { qqAlbumDesc = await fetchQQAlbumDesc(amid); } catch (_) { qqAlbumDesc = ''; }
      sendJSON(res, {
        ok: true,
        provider: 'qq',
        albumTotal: allTracks.length,
        savedTotal: tracks.length,
        album: {
          id: 'qq:' + amid,
          name: a.name || '',
          artist: a.artist || '',
          cover: a.cover || '',
          // QQ 专辑端点提供发行日期（实测形如 2017-09-08）
          releaseDate: a.releaseDate || '',
          // 简介：主接口不返回，走独立的 GetAlbumDetail -> basicInfo.desc
          description: qqAlbumDesc,
        },
        tracks: tracks,
        total: allTracks.length,
      });
    } catch (err) {
      console.error('[QQAlbumTracksLib]', err);
      sendJSON(res, { error: err.message, provider: 'qq', tracks: [] }, 500);
    }
    return;
  }

  // QQ 资料库艺人（只读）。身份键用 artistMid。
  if (pn === '/api/qq/library/artists') {
    try {
      const lib2 = await collectQQLibrary();
      if (!lib2.loggedIn) {
        sendJSON(res, { ok: false, error: 'NOT_LOGGED_IN', provider: 'qq', artists: [], total: 0 });
        return;
      }
      const artists = qqLibrary.artistsFromSongs(lib2.songs);
      // 头像：QQ 的歌手详情端点提供 avatar，拿 artistMid 再发一次请求。
      // **必须走缓存**：269 个艺人逐个请求实测 7.9s，而且每次打开都重来。
      // 缓存键用 qq-avatar，与详情页的 qq-meta（含名称/简介）分开，
      // 否则列表只存了头像，详情页会误以为元数据已齐而跳过取名/简介。
      const qqNeed = [];
      artists.forEach(function (a) {
        if (!a || !a.artistMid) return;
        const hit = artistMetaCache.get('qq-avatar', a.artistMid);
        if (hit) {
          if (hit.image) {
            a.image = hit.image;
            a.hasImage = true;
            a.imageRule = 'qq-artist-avatar';
          }
          return;
        }
        qqNeed.push(a);
      });
      const ENRICH = Math.min(qqNeed.length, Math.max(0, parseInt(url.searchParams.get('enrich') || String(qqNeed.length), 10) || qqNeed.length));
      const CONC = 8;
      let cursor = 0;
      async function enrich() {
        while (cursor < ENRICH) {
          const a = qqNeed[cursor]; cursor += 1;
          if (!a || !a.artistMid) continue;
          let image = '';
          try {
            const d = await handleQQArtistDetail(a.artistMid, 10);
            image = String((d && d.artist && d.artist.avatar) || '').replace(/^http:/i, 'https:');
            if (image) {
              a.image = image;
              a.hasImage = true;
              a.imageRule = 'qq-artist-avatar';
            }
          } catch (_) { continue; }   // 失败不写缓存，下次还会重试
          // 成功（含确认「没有头像」的空值）才写缓存，TTL 到期会重新取
          artistMetaCache.set('qq-avatar', a.artistMid, { image: image });
        }
      }
      const ws = [];
      for (let i = 0; i < Math.min(CONC, ENRICH); i += 1) ws.push(enrich());
      await Promise.all(ws);
      artistMetaCache.flush();
      sendJSON(res, {
        ok: true,
        provider: 'qq',
        artists: artists,
        total: artists.length,
        withImage: artists.filter(function (x) { return x.hasImage; }).length,
        songTotal: lib2.songs.length,
      });
    } catch (err) {
      console.error('[QQLibraryArtists]', err);
      sendJSON(res, { ok: false, error: err.message, provider: 'qq', artists: [], total: 0 }, 500);
    }
    return;
  }

  // QQ 艺人详情（只读）。与另两个源同形；作品只含个人库里确实有的。
  if (pn === '/api/qq/library/artist/detail') {
    try {
      const amid = String(url.searchParams.get('id') || '').replace(/^qq:/, '').trim();
      if (!amid) { sendJSON(res, { ok: false, error: 'MISSING_ARTIST_ID' }, 400); return; }
      let qName = String(url.searchParams.get('name') || '');
      let qImage = '';
      let qBio = null;
      // **必须走缓存**：详情请求每次 0.4s 左右，同一艺人反复打开没必要重取。
      const cachedQQ5 = artistMetaCache.get('qq-meta', amid);
      if (cachedQQ5) {
        if (cachedQQ5.name) qName = cachedQQ5.name;
        qImage = String(cachedQQ5.image || '');
        if (cachedQQ5.bio) qBio = cachedQQ5.bio;
      } else {
        try {
          const d = await handleQQArtistDetail(amid, 10);
          const ar = (d && d.artist) || {};
          if (ar.name) qName = ar.name;
          if (ar.avatar) qImage = String(ar.avatar).replace(/^http:/i, 'https:');
          if (ar.introduction) {
            qBio = {
              extract: String(ar.introduction),
              title: ar.name || qName,
              url: 'https://y.qq.com/n/ryqq/singer/' + amid,
              description: '',
              lang: 'zh',
              source: 'QQ 音乐',
            };
          }
          artistMetaCache.set('qq-meta', amid, { name: qName, image: qImage, bio: qBio });
          artistMetaCache.flush();
        } catch (_) { /* 取不到就留空，不编造；失败不写缓存 */ }
      }
      // 个人库里该艺人的作品
      const lib3 = await collectQQLibrary();
      const mine = (lib3.songs || []).filter(function (sg) {
        if (String(sg.artistMid || '') === amid) return true;
        if (String(sg.artistId || '') === amid) return true;
        return (sg.artists || []).some(function (a) { return String(a && (a.mid || a.id)) === amid; });
      });
      const byAlbum = new Map();
      mine.forEach(function (sg) {
        const key = String(sg.albumId || '');
        if (!key) return;
        if (!byAlbum.has(key)) byAlbum.set(key, { id: key, name: sg.albumName || '未命名专辑', cover: sg.cover || '', songs: [] });
        const rec = byAlbum.get(key);
        rec.songs.push(sg);
        if (!rec.cover && sg.cover) rec.cover = sg.cover;
      });
      const releases = Array.from(byAlbum.values()).map(function (r) {
        return {
          libraryAlbumId: 'qq:' + r.id,
          name: r.name,
          cover: r.cover,
          releaseDate: '',
          songCount: r.songs.length,
          type: 'album',
        };
      });
      if (!qName) qName = (mine[0] && mine[0].artist) || '';
      sendJSON(res, {
        ok: true,
        provider: 'qq',
        artistId: 'qq:' + amid,
        name: qName,
        genres: [],
        image: qImage,
        hasImage: !!qImage,
        imageRule: qImage ? 'qq-artist-avatar' : '',
        wiki: qBio,
        wikiLang: qBio ? 'zh' : '',
        songTotal: mine.length,
        releaseTotal: releases.length,
        sections: { album: releases, single: [], ep: [], unknown: [] },
      });
    } catch (err) {
      console.error('[QQArtistDetailLib]', err);
      sendJSON(res, { ok: false, error: err.message, provider: 'qq' }, 500);
    }
    return;
  }

  // 酷狗 → 音乐资料库（只读）。与网易云端点**同形**，前端切源即可复用渲染。
  // 个人库 = 全部歌单的曲目（去重），只显示确实收藏了的内容。
  if (pn === '/api/kugou/library/index') {
    try {
      const kgCookie = typeof kugouCookie === 'string' ? kugouCookie : '';
      if (!kgCookie || !kugouCookieHasLogin(kgCookie)) {
        sendJSON(res, { ok: false, error: 'NOT_LOGGED_IN', provider: 'kugou', albums: [], playlists: [], songs: 0 });
        return;
      }
      const kgUid = kugouCookieUserId(kgCookie) || '';
      const lib = await collectKugouLibrary(kgCookie);
      const playlists = lib.rawPlaylists.map(pl => kugouLibrary.toLibraryPlaylist(pl)).filter(Boolean);
      const seen = lib.ids;
      const songs = lib.songs;
      const albums = kugouLibrary.albumsFromSongs(songs)
        .map(kugouLibrary.toAppleShapedAlbumCard).filter(Boolean);
      sendJSON(res, {
        ok: true,
        provider: 'kugou',
        userId: kgUid,
        playlists: playlists,
        songs: songs.length,
        savedSongIds: Array.from(seen),
        albums: albums,
        counts: { playlists: playlists.length, songs: songs.length, albums: albums.length },
      });
    } catch (err) {
      console.error('[KugouLibraryIndex]', err);
      sendJSON(res, { ok: false, error: err.message, provider: 'kugou', albums: [], playlists: [], songs: 0 }, 500);
    }
    return;
  }

  // 酷狗歌单曲目（只读）。与网易云/Apple 同形，供歌单详情页使用。
  // 按歌单**原始顺序**返回（分页取全），并转成资料库 schema。
  if (pn === '/api/kugou/library/playlist/tracks') {
    try {
      const kgCookie5 = typeof kugouCookie === 'string' ? kugouCookie : '';
      if (!kgCookie5 || !kugouCookieHasLogin(kgCookie5)) {
        sendJSON(res, { ok: false, error: 'NOT_LOGGED_IN', provider: 'kugou', tracks: [] }, 400);
        return;
      }
      const pid = String(url.searchParams.get('id') || '').replace(/^kg:/, '').trim();
      if (!pid) { sendJSON(res, { ok: false, error: 'MISSING_PLAYLIST_ID', tracks: [] }, 400); return; }
      // 不带 paged -> 内部逐页取全；酷狗歌单可到数百首
      const res5 = await handleKugouPlaylistTracks(pid, kgCookie5, {});
      if (res5 && res5.error) {
        sendJSON(res, { ok: false, provider: 'kugou', error: res5.error, message: res5.message || '', tracks: [] }, 200);
        return;
      }
      const raw5 = (res5 && (res5.tracks || res5.songs || res5.data)) || [];
      const tracks = kugouLibrary.toLibrarySongs(raw5);
      sendJSON(res, {
        ok: true,
        provider: 'kugou',
        playlist: { id: 'kg:' + pid, name: '', cover: '', trackCount: tracks.length },
        tracks: tracks,
        total: Number((res5 && res5.total) || tracks.length) || tracks.length,
        truncated: false,
      });
    } catch (err) {
      console.error('[KugouPlaylistTracks]', err);
      sendJSON(res, { ok: false, error: err.message, provider: 'kugou', tracks: [] }, 500);
    }
    return;
  }

  // 酷狗资料库艺人（只读）。与网易云/Apple 同形。
  // 身份键用 artistId；艺人从已收藏曲目聚合。
  // 头像：酷狗没有艺人详情接口，所以**不编造头像** —— 留空由前端用首字母占位。
  if (pn === '/api/kugou/library/artists') {
    try {
      const kgCookie3 = typeof kugouCookie === 'string' ? kugouCookie : '';
      if (!kgCookie3 || !kugouCookieHasLogin(kgCookie3)) {
        sendJSON(res, { ok: false, error: 'NOT_LOGGED_IN', provider: 'kugou', artists: [], total: 0 });
        return;
      }
      const lib3 = await collectKugouLibrary(kgCookie3);
      const all3 = lib3.songs;
      const artists = kugouLibrary.artistsFromSongs(all3);
      // 酷狗把「基础信息」与「详细资料」分开：曲目只给 artists[{id,name}]，
      // 头像(imgurl)与简介(intro)必须拿 singerid 再发一次歌手详情请求。
      // **必须走缓存**：474 个艺人逐个请求实测 2.2s，且每次打开重来。
      const kgNeed = [];
      artists.forEach(function (a) {
        if (!a || !a.artistId) return;
        const hit = artistMetaCache.get('kugou-avatar', a.artistId);
        if (hit) {
          if (hit.image) {
            a.image = hit.image;
            a.hasImage = true;
            a.imageRule = 'kugou-singer-imgurl';
          }
          return;
        }
        kgNeed.push(a);
      });
      const ENRICH = Math.min(kgNeed.length, Math.max(0, parseInt(url.searchParams.get('enrich') || String(kgNeed.length), 10) || kgNeed.length));
      const CONC = 8;
      let cursor3 = 0;
      async function enrich3() {
        while (cursor3 < ENRICH) {
          const a = kgNeed[cursor3]; cursor3 += 1;
          if (!a) continue;
          let image = '';
          try {
            const info = await handleKugouSingerInfo(a.artistId);
            image = (info && info.ok && info.avatar) ? info.avatar : '';
            if (image) {
              a.image = image;
              a.hasImage = true;
              a.imageRule = 'kugou-singer-imgurl';
            }
          } catch (_) { continue; }   // 失败不写缓存，下次重试
          artistMetaCache.set('kugou-avatar', a.artistId, { image: image });
        }
      }
      const ws3 = [];
      for (let i = 0; i < Math.min(CONC, ENRICH); i += 1) ws3.push(enrich3());
      await Promise.all(ws3);
      artistMetaCache.flush();
      sendJSON(res, {
        ok: true,
        provider: 'kugou',
        artists: artists,
        total: artists.length,
        withImage: artists.filter(function (x) { return x.hasImage; }).length,
        songTotal: all3.length,
      });
    } catch (err) {
      console.error('[KugouLibraryArtists]', err);
      sendJSON(res, { ok: false, error: err.message, provider: 'kugou', artists: [], total: 0 }, 500);
    }
    return;
  }

  // 酷狗艺人详情（只读）。与网易云同形；作品只含个人库里确实有的。
  if (pn === '/api/kugou/library/artist/detail') {
    try {
      const aid = String(url.searchParams.get('id') || '').replace(/^kg:/, '').trim();
      if (!aid) { sendJSON(res, { ok: false, error: 'MISSING_ARTIST_ID' }, 400); return; }
      const kgCookie4 = typeof kugouCookie === 'string' ? kugouCookie : '';
      const lib4 = await collectKugouLibrary(kgCookie4);
      const all4 = lib4.songs;
      const mine = all4.filter(function (sg) {
        if (String(sg.artistId || '') === aid) return true;
        return (sg.artists || []).some(function (a) { return String(a && a.id) === aid; });
      });
      const byAlbum = new Map();
      mine.forEach(function (sg) {
        const key = String(sg.albumId || '');
        if (!key) return;
        if (!byAlbum.has(key)) byAlbum.set(key, { id: key, name: sg.albumName || '未命名专辑', cover: sg.cover || '', songs: [] });
        const rec = byAlbum.get(key);
        rec.songs.push(sg);
        if (!rec.cover && sg.cover) rec.cover = sg.cover;
      });
      const releases = Array.from(byAlbum.values()).map(function (r) {
        return {
          libraryAlbumId: 'kg:' + r.id,
          name: r.name,
          cover: r.cover,
          releaseDate: '',
          songCount: r.songs.length,
          type: 'album',
        };
      });
      // 歌手详细资料：头像与简介都在这里 —— 拿 singerid 再发一次请求才有。
      // 歌单曲目只给 artists[{id,name}]，那是「基础信息」，不含 imgurl / intro。
      let kgName = String(url.searchParams.get('name') || '');
      let kgImage = '';
      let kgBio = null;
      try {
        const singerInfo = await handleKugouSingerInfo(aid);
        if (singerInfo && singerInfo.ok) {
          if (singerInfo.name) kgName = singerInfo.name;
          if (singerInfo.avatar) kgImage = singerInfo.avatar;
          if (singerInfo.intro) {
            kgBio = {
              extract: singerInfo.intro,
              title: singerInfo.name || kgName,
              url: 'https://www.kugou.com/singer/' + aid + '.html',
              description: '',
              lang: 'zh',
              source: '酷狗音乐',
            };
          }
        }
      } catch (_) { /* 取不到就留空，不编造 */ }
      if (!kgName) kgName = (mine[0] && mine[0].artist) || '';
      sendJSON(res, {
        ok: true,
        provider: 'kugou',
        artistId: 'kg:' + aid,
        name: kgName,
        genres: [],
        image: kgImage,
        hasImage: !!kgImage,
        imageRule: kgImage ? 'kugou-singer-imgurl' : '',
        // 简介来自歌手详情接口，来源如实标注；拿不到就不显示
        wiki: kgBio,
        wikiLang: kgBio ? 'zh' : '',
        songTotal: mine.length,
        releaseTotal: releases.length,
        sections: { album: releases, single: [], ep: [], unknown: [] },
      });
    } catch (err) {
      console.error('[KugouArtistDetail]', err);
      sendJSON(res, { ok: false, error: err.message, provider: 'kugou' }, 500);
    }
    return;
  }

  // 酷狗专辑曲目（只读）。与网易云同形与同一过滤规则。
  // 酷狗没有独立的专辑详情接口，所以专辑曲目取自已收藏曲目里属于该专辑的那些。
  if (pn === '/api/kugou/library/album/tracks') {
    try {
      const rawId = String(url.searchParams.get('id') || '').replace(/^kg:/, '').trim();
      if (!rawId) { sendJSON(res, { error: 'MISSING_ALBUM_ID', tracks: [] }, 400); return; }
      const kgCookie2 = typeof kugouCookie === 'string' ? kugouCookie : '';
      const lib2 = await collectKugouLibrary(kgCookie2);
      const all = lib2.songs;
      const mine = all.filter(function (sg) { return String(sg.albumId) === rawId; });
      // 专辑详细资料：与歌手同理，歌单曲目只给 albumId/albumName（基础信息），
      // 简介(intro)与发行日期(publishtime)要拿 albumid 再发一次详情请求。
      // 实测 12 张抽样中 9 张有简介；确实没有的返回空串，前端整块隐藏。
      let kgAlbumName = mine.length ? mine[0].albumName : '';
      let kgAlbumArtist = mine.length ? mine[0].artist : '';
      let kgAlbumCover = mine.length ? mine[0].cover : '';
      let kgAlbumIntro = '';
      let kgAlbumDate = '';
      try {
        const ai = await handleKugouAlbumInfo(rawId);
        if (ai && ai.ok) {
          if (ai.name) kgAlbumName = ai.name;
          if (ai.artist) kgAlbumArtist = ai.artist;
          if (ai.cover) kgAlbumCover = ai.cover;
          kgAlbumIntro = ai.intro || '';
          kgAlbumDate = ai.releaseDate || '';
        }
      } catch (_) { /* 取不到就留空，不编造 */ }
      sendJSON(res, {
        ok: true,
        provider: 'kugou',
        album: {
          id: 'kg:' + rawId,
          name: kgAlbumName,
          artist: kgAlbumArtist,
          cover: kgAlbumCover,
          // publishtime 实测形如 2020-08-28 00:00:00，已归一为 YYYY-MM-DD；解析不出就留空
          releaseDate: kgAlbumDate,
          // 简介：有就显示，为空由前端整块隐藏
          description: kgAlbumIntro,
        },
        tracks: mine,
        albumTotal: mine.length,
        savedTotal: mine.length,
        total: mine.length,
      });
    } catch (err) {
      console.error('[KugouAlbumTracks]', err);
      sendJSON(res, { error: err.message, provider: 'kugou', tracks: [] }, 500);
    }
    return;
  }

  // 网易云资料库艺人（只读）。与 /api/apple/library/artists 同形。
  // 身份键用 artistId；艺人来自**已收藏的曲目**（与 Apple 从已保存曲目聚合同一语义）。
  // 头像用 artist_detail 的 avatar，**绝不用曲目封面冒充**。
  if (pn === '/api/netease/library/artists') {
    try {
      const info4 = await getLoginInfo();
      if (!info4.loggedIn || !info4.userId) {
        sendJSON(res, { ok: false, error: 'NOT_LOGGED_IN', provider: 'netease', artists: [], total: 0 });
        return;
      }
      // 首次加载完就进缓存：之后切到艺人轴/再来回切源都不必重扫个人库、重抓头像。
      const ck = String(url.searchParams.get('refresh') || '') === '1' ? '' : neteaseArtistsCache.get(info4.userId);
      if (ck) {
        sendJSON(res, Object.assign({}, ck, { fromCache: true }));
        return;
      }
      // 磁盘缓存：跨进程复用上次的艺人结果（含头像）。
      // 没有它，每次启动都要重扫个人库 + 重抓 378 位头像，实测 11s。
      const diskHit4 = String(url.searchParams.get('refresh') || '') === '1'
        ? null
        : artistMetaCache.get('netease-artists', info4.userId, 30 * 60 * 1000);
      if (diskHit4 && Array.isArray(diskHit4.artists)) {
        neteaseArtistsCache.set(info4.userId, diskHit4);
        sendJSON(res, Object.assign({}, diskHit4, { fromCache: true }));
        return;
      }
      const libAll = await collectNeteaseLibrarySongs(info4.userId);
      const allSongs4 = libAll.songs;
      const artists = neteaseLibrary.artistsFromSongs(allSongs4);
      // 头像：并发抓取（有上限，避免滥用接口）。串行 372 位实测要 18.8 秒，
      // 并发 8 路后显著缩短；结果会进缓存，所以只慢这一次。
      const ENRICH_LIMIT = Math.min(artists.length, Math.max(0, parseInt(url.searchParams.get('enrich') || String(artists.length), 10) || artists.length));
      const CONC = 8;
      let cursor = 0;
      async function enrichWorker() {
        const cookieNow = typeof userCookie === 'string' ? userCookie : '';
        while (cursor < ENRICH_LIMIT) {
          const idx = cursor; cursor += 1;
          const a = artists[idx];
          if (!a) continue;
          if (!a.artistId) continue;
          // 单个头像也落盘：结果缓存过期后重建时，不必再为 378 位艺人重发详情请求。
          const hitAv4 = artistMetaCache.get('netease-avatar', a.artistId);
          if (hitAv4) {
            if (hitAv4.image) {
              a.image = hitAv4.image;
              a.hasImage = true;
              a.imageRule = 'netease-avatar';
            }
            continue;
          }
          let image4 = '';
          try {
            const rr = await artist_detail({ id: a.artistId, cookie: cookieNow, timestamp: Date.now() });
            const ab = (rr && rr.body) || {};
            const av = ab.artist || (ab.data && ab.data.artist) || {};
            const raw = String(av.avatar || av.picUrl || av.img1v1Url || '').trim();
            if (raw) image4 = raw.replace(/^http:/i, 'https:');
            if (image4) {
              a.image = image4;
              a.hasImage = true;
              a.imageRule = 'netease-avatar';
            }
          } catch (_) { continue; }   // 失败不写缓存，下次重试
          artistMetaCache.set('netease-avatar', a.artistId, { image: image4 });
        }
      }
      const workers = [];
      for (let w = 0; w < Math.min(CONC, ENRICH_LIMIT); w += 1) workers.push(enrichWorker());
      await Promise.all(workers);
      const payload = {
        ok: true,
        provider: 'netease',
        artists: artists,
        total: artists.length,
        withImage: artists.filter(function (x) { return x.hasImage; }).length,
        songTotal: allSongs4.length,
      };
      neteaseArtistsCache.set(info4.userId, payload);
      artistMetaCache.set('netease-artists', info4.userId, payload);
      artistMetaCache.flush();
      sendJSON(res, Object.assign({}, payload, { fromCache: false }));
    } catch (err) {
      console.error('[NeteaseLibraryArtists]', err);
      sendJSON(res, { ok: false, error: err.message, provider: 'netease', artists: [], total: 0 }, 500);
    }
    return;
  }

  // 网易云 → 音乐资料库（只读）。
  // 产出与 /api/apple/library/index 的 albums 同形数据 + 歌单列表 + 曲目统计，
  // 这样音乐资料库切源时不必改渲染代码。
  // 数据不确定的字段一律留空（发行日期、加入日期），绝不用推测值填充。
  if (pn === '/api/netease/library/index') {
    try {
      const info = await getLoginInfo();
      if (!info.loggedIn || !info.userId) {
        sendJSON(res, { ok: false, error: 'NOT_LOGGED_IN', provider: 'netease', albums: [], playlists: [], songs: 0 });
        return;
      }
      // 歌单列表与曲目来自**同一份缓存**：collectNeteaseLibrarySongs 冷启动时本来就已经
      // 拉过歌单，再单独请求一次只是白等（实测 0.3–0.6s）。只有显式指定 playlistId 时
      // 才走独立请求 —— 那条路径不需要全量曲目。
      const explicit = String(url.searchParams.get('playlistId') || '');
      let libCached = null;
      let raw = [];
      if (explicit) {
        raw = await fetchAllNeteaseUserPlaylists(info.userId, 0);
      } else {
        libCached = await collectNeteaseLibrarySongs(info.userId);
        raw = (libCached && Array.isArray(libCached.playlists))
          ? libCached.playlists
          : await fetchAllNeteaseUserPlaylists(info.userId, 0);
      }
      // 必须先过既有的 mapNeteasePlaylistMeta：它负责 coverImgUrl -> cover、
      // creator.nickname -> creator。直接把原始对象喂给适配层会得到
      // cover 为空、creator 变成 "[object Object]"。
      const playlists = raw
        .map(pl => neteaseLibrary.toLibraryPlaylist(mapNeteasePlaylistMeta(pl, pl && pl.id)))
        .filter(Boolean);
      // 「喜欢的音乐」在网易云就是一个 specialType=5 的歌单，不需要单独接口
      const liked = playlists.filter(pl => pl.isLiked);
      // 个人库 = **所有**「喜欢」歌单的曲目（去重）。
      // 之前只取第一个，实测该账号有三个喜欢歌单（8/251/286 首），会漏掉大量曲目。
      const targetId = explicit || (liked[0] && liked[0].id) || (playlists[0] && playlists[0].id) || '';
      let songs = [];
      let truncated = false;
      // 个人库 = 用户**全部歌单**的曲目（去重），与 Apple 的"已保存曲目"同一语义。
      // 只取 specialType=5 会严重漏歌 —— 实测该账号三个歌单里只有一个是 5，
      // 但另外两个（251/286 首）同样是他自己的资料库。
      if (explicit) {
        const dEx = await fetchAllNeteasePlaylistTracks(explicit);
        const rawEx = (dEx && dEx.rawTracks) || [];
        const totalEx = Number((dEx && dEx.playlistMeta && dEx.playlistMeta.trackCount) || 0);
        truncated = totalEx > 0 && rawEx.length < totalEx;
        songs = neteaseLibrary.toLibrarySongs(rawEx.map(mapSongRecord));
      } else {
        songs = (libCached || { songs: [] }).songs;
      }
      const seenSongIds = new Set(songs.map(function (x) { return x.sourceSongId; }));
      rememberNeteaseSavedSongs(info.userId, seenSongIds);
      const albums = neteaseLibrary.albumsFromSongs(songs).map(neteaseLibrary.toAppleShapedAlbumCard).filter(Boolean);
      sendJSON(res, {
        ok: true,
        provider: 'netease',
        userId: info.userId,
        playlists: playlists,
        likedPlaylists: liked.map(pl => ({ id: pl.id, name: pl.name, trackCount: pl.trackCount })),
        activePlaylistId: targetId,
        songs: songs.length,
        truncated: truncated,
        // 已收藏曲目的 id 集合：专辑详情据此只显示"确实进了个人库"的那几首
        savedSongIds: Array.from(seenSongIds),
        albums: albums,
        counts: {
          playlists: playlists.length,
          likedPlaylists: liked.length,
          songs: songs.length,
          albums: albums.length,
        },
      });
    } catch (err) {
      console.error('[NeteaseLibraryIndex]', err);
      sendJSON(res, { ok: false, error: err.message, provider: 'netease', albums: [], playlists: [], songs: 0 }, 500);
    }
    return;
  }

  if (pn === '/api/playlist/tracks') {
    try {
      const id = url.searchParams.get('id');
      if (!id) { sendJSON(res, { error: 'Missing playlist id', tracks: [] }, 400); return; }

      const pageLimit = parseInt(url.searchParams.get('limit') || '0', 10) || 0;
      const pageOffset = parseInt(url.searchParams.get('offset') || '0', 10) || 0;
      if (pageLimit || pageOffset) {
        const pageData = await fetchNeteasePlaylistTracksPage(id, pageLimit || 48, pageOffset);
        const pageTracks = (pageData.rawTracks || []).map(mapSongRecord).filter(t => t.id);
        sendJSON(res, {
          playlist: pageData.playlistMeta || { id, name: '', cover: '', trackCount: 0 },
          tracks: pageTracks,
          offset: pageData.offset,
          limit: pageData.limit,
          nextOffset: pageData.nextOffset,
          hasMore: pageData.hasMore,
          total: pageData.total || Number(pageData.playlistMeta && pageData.playlistMeta.trackCount) || 0,
          partial: true,
        });
        return;
      }

      const syncedData = await fetchAllNeteasePlaylistTracks(id);
      const syncedPlaylistMeta = syncedData.playlistMeta || { id, name: '', cover: '', trackCount: 0 };
      const syncedRawTracks = syncedData.rawTracks || [];
      // 必须经适配层归一化：mapSongRecord 给的 duration 是**毫秒**，
      // 而详情页的 fmtDuration 期望**秒** —— 不转换就会把 214613 显示成 3576:53。
      // 适配后同时得到 librarySongId（Apple 那边由 mapAppleTrack 负责同样的事）。
      const syncedTracks = neteaseLibrary.toLibrarySongs(
        syncedRawTracks.map(mapSongRecord).filter(t => t.id)
      );
      if (!syncedPlaylistMeta.trackCount) syncedPlaylistMeta.trackCount = syncedTracks.length;
      sendJSON(res, { playlist: syncedPlaylistMeta, tracks: syncedTracks });
      return;

    } catch (err) {
      console.error('[PlaylistTracks]', err);
      sendJSON(res, { error: err.message, tracks: [] }, 500);
    }
    return;
  }

  // ---------- 封面代理 (带 CORS 头, 给 canvas 提取像素用) ----------
  if (pn === '/api/cover') {
    try {
      const coverUrl = url.searchParams.get('url');
      // URL 校验: 必须是 http(s) 开头, 否则直接 404 (不要让 fetch 抛错)
      if (!coverUrl || !/^https?:\/\//i.test(coverUrl)) {
        res.writeHead(400, { 'Access-Control-Allow-Origin': '*' });
        res.end('Invalid cover url');
        return;
      }
      const resp = await fetch(coverUrl, { headers: { 'User-Agent': UA, 'Referer': 'https://music.163.com/' } });
      const ct  = resp.headers.get('content-type') || 'image/jpeg';
      const cl  = resp.headers.get('content-length');
      const hdr = {
        'Content-Type': ct,
        'Access-Control-Allow-Origin': '*',
        'Cross-Origin-Resource-Policy': 'cross-origin',
        'Cache-Control': 'public, max-age=86400',
      };
      if (cl) hdr['Content-Length'] = cl;
      res.writeHead(resp.status, hdr);
      const reader = resp.body.getReader();
      while (true) { const c = await reader.read(); if (c.done) break; res.write(c.value); }
      res.end();
    } catch (err) { console.error('[Cover]', err); res.writeHead(500); res.end(); }
    return;
  }

  // ---------- 音频代理 (支持 Range) ----------
  if (pn === '/api/audio') {
    try {
      const audioUrl = url.searchParams.get('url');
      if (!audioUrl) { res.writeHead(400); res.end('Missing url'); return; }
      const range = req.headers.range || '';
      if (audioUrl.includes('#auth=')) {
        const decrypted = await getQishuiDecryptedAudio(audioUrl);
        if (decrypted && decrypted.buffer) {
          sendAudioBuffer(res, decrypted.buffer, decrypted.contentType, range);
          return;
        }
      }
      const hdr = audioProxyHeadersFor(audioUrl, range);
      const up = await fetchWithTimeout(audioUrl, { headers: hdr }, 9000);
      const out = {
        'Content-Type': audioContentTypeForUrl(audioUrl, up.headers.get('content-type')),
        'Access-Control-Allow-Origin': '*',
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'no-store',
      };
      const cl = up.headers.get('content-length'); if (cl) out['Content-Length'] = cl;
      const cr = up.headers.get('content-range');  if (cr) out['Content-Range']  = cr;
      res.writeHead(up.status, out);
      if (!up.body) { res.end(); return; }
      const reader = up.body.getReader();
      let clientClosed = false;
      const closeReader = () => {
        clientClosed = true;
        try { Promise.resolve(reader.cancel()).catch(() => {}); } catch (_) {}
      };
      res.once('close', closeReader);
      try {
        while (!clientClosed) {
          const c = await readStreamChunkWithTimeout(reader, 12000);
          if (c.done) break;
          res.write(c.value);
        }
      } finally {
        res.removeListener('close', closeReader);
        if (clientClosed) {
          try { await reader.cancel(); } catch (_) {}
        }
      }
      if (clientClosed) return;
      res.end();
    } catch (err) {
      console.error('[Audio]', err && (err.code || err.name || err.message || 'AUDIO_PROXY_FAILED'));
      if (res.headersSent) {
        try { res.destroy(); } catch (_) {}
      } else {
        res.writeHead(err && err.name === 'AbortError' ? 504 : 502, { 'Cache-Control': 'no-store' });
        res.end();
      }
    }
    return;
  }

  if (pn === '/api/smart-shuffle/candidates') {
    try {
      const limit = Math.max(1, Math.min(3000, parseInt(url.searchParams.get('limit') || '800', 10) || 800));
      const requested = String(url.searchParams.get('sources') || 'netease,qq,kugou,qishui')
        .split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
      // 缓存键**不能带 limit**: 否则 limit=3000 与 limit=3 会各自穿透一次, 每次都重跑四源全量抓取。
      // 缓存整个池, 再按请求切片。
      const cacheKey = requested.slice().sort().join(',');
      const cached = smartShufflePoolCache.get(cacheKey);
      if (cached && Date.now() - cached.at < SMART_SHUFFLE_POOL_TTL_MS) {
        sendJSON(res, smartShuffleSlicePool(cached.value, limit));
        return;
      }

      // 每个源独立 try/catch: 一个源挂了不能拖垮另外三个。
      const collectOne = async (provider) => {
        try {
          if (provider === 'netease') {
            const info = await getLoginInfo();
            if (!info || !info.loggedIn || !userCookie) return { provider, loggedIn: false, songs: [], error: 'NOT_LOGGED_IN' };
            const lib = await collectNeteaseLibrarySongs(info.userId);
            return { provider, loggedIn: true, songs: (lib && lib.songs) || [], playlists: [] };
          }
          if (provider === 'qq') {
            const lib = await collectQQLibrary();
            if (!lib || !lib.loggedIn) return { provider, loggedIn: false, songs: [], error: 'NOT_LOGGED_IN' };
            return { provider, loggedIn: true, songs: lib.songs || [], playlists: lib.rawPlaylists || [] };
          }
          if (provider === 'kugou') {
            const cookie = typeof kugouCookie === 'string' ? kugouCookie : '';
            if (!cookie || !kugouCookieHasLogin(cookie)) return { provider, loggedIn: false, songs: [], error: 'NOT_LOGGED_IN' };
            const lib = await collectKugouLibrary(cookie);
            return { provider, loggedIn: true, songs: (lib && lib.songs) || [], playlists: (lib && lib.rawPlaylists) || [] };
          }
          if (provider === 'qishui') {
            const lib = await collectQishuiLibrary();
            if (!lib || !lib.loggedIn) return { provider, loggedIn: false, songs: [], error: 'NOT_LOGGED_IN' };
            return { provider, loggedIn: true, songs: lib.songs || [], playlists: lib.rawPlaylists || [] };
          }
          return { provider, loggedIn: false, songs: [], error: 'UNKNOWN_SOURCE' };
        } catch (err) {
          return { provider, loggedIn: false, songs: [], error: (err && err.message) || 'SOURCE_FAILED' };
        }
      };

      const raw = [];
      const sourceStats = {};
      for (let i = 0; i < requested.length; i++) {
        const provider = requested[i];
        const result = await collectOne(provider);
        sourceStats[provider] = {
          loggedIn: !!result.loggedIn,
          playlists: (result.playlists || []).length,
          tracks: (result.songs || []).length,
          usable: 0,
          error: result.error || '',
        };
        (result.songs || []).forEach((song) => {
          if (smartShuffleCandidateUsable(song)) { raw.push(song); sourceStats[provider].usable += 1; }
        });
      }

      let clusters = [];
      try { clusters = smartShuffleMergeCandidates(raw); }
      catch (err) {
        // 归并失败绝不能变成"没有候选池就崩": 退化成不去重, 但仍然给出候选
        console.error('[SmartShuffleMerge]', err);
        clusters = raw.map((song) => [song]);
      }
      const built = clusters.map(smartShuffleBuildCandidate);

      const payload = {
        ok: true,
        generatedAt: Date.now(),
        scoring: 'renderer',
        playabilityVerified: false,
        sources: sourceStats,
        counts: {
          raw: raw.length,
          merged: clusters.length,
          pool: built.length,
          // 必须统计**整个池**, 不能只统计被 limit 截断的那几首 —— 那会让人误判归并率
          crossSource: built.filter((c) => c.crossSource).length,
        },
        candidates: built,
      };
      smartShufflePoolCacheSet(cacheKey, payload);
      sendJSON(res, smartShuffleSlicePool(payload, limit));
    } catch (err) {
      console.error('[SmartShuffleCandidates]', err);
      // 全链路失败 -> 空池 + ok:false, 让渲染端走"原队列"安全阀
      sendJSON(res, { ok: false, error: err.code || err.message, candidates: [], counts: { raw: 0, merged: 0, returned: 0, crossSource: 0 } }, 500);
    }
    return;
  }
  // 发现层: 给几个**种子**歌曲取"相似、但不在资料库"的候选。
  // 只负责取数与归一化, 不打分不排序(与服务端"从不评分"的约束一致)。
  if (pn === '/api/smart-shuffle/similar') {
    try {
      const limit = Math.max(1, Math.min(12, parseInt(url.searchParams.get('limit') || '8', 10) || 8));
      const seedIds = String(url.searchParams.get('seeds') || '')
        .split(',')
        .map((s) => s.trim())
        .filter((s) => /^\d+$/.test(s))
        .slice(0, 8);
      if (!seedIds.length) {
        sendJSON(res, { ok: false, error: 'NO_SEEDS', candidates: [], counts: { seeds: 0, raw: 0, returned: 0 } });
        return;
      }
      const cacheKey = seedIds.join(',') + '|' + limit;
      const cached = smartShuffleSimilarCache.get(cacheKey);
      if (cached && Date.now() - cached.at < SMART_SHUFFLE_SIMILAR_TTL_MS) {
        sendJSON(res, cached.value);
        return;
      }
      const cookie = typeof userCookie === 'string' ? userCookie : '';
      const seen = new Set(seedIds);
      const built = [];
      const seedStats = [];
      for (let i = 0; i < seedIds.length; i++) {
        const seedId = seedIds[i];
        let rows = [];
        let error = '';
        try {
          const resp = await simi_song({ id: seedId, limit: limit, cookie: cookie });
          rows = (resp && resp.body && Array.isArray(resp.body.songs)) ? resp.body.songs : [];
        } catch (err) {
          error = (err && err.message) || 'SIMI_FAILED';
        }
        let kept = 0;
        rows.forEach((song) => {
          const candidate = smartShuffleSimilarCandidate(song, seedId);
          if (!candidate.id || !candidate.name || !candidate.artist) return;
          if (seen.has(candidate.id)) return;
          seen.add(candidate.id);
          built.push(candidate);
          kept += 1;
        });
        seedStats.push({ seedId: seedId, got: rows.length, kept: kept, error: error });
      }
      const payload = {
        ok: true,
        scoring: 'renderer',
        playabilityVerified: false,
        source: 'netease-simi',
        seeds: seedStats,
        counts: {
          seeds: seedIds.length,
          raw: seedStats.reduce((n, s) => n + s.got, 0),
          returned: built.length,
        },
        candidates: built,
      };
      smartShuffleSimilarCacheSet(cacheKey, payload);
      sendJSON(res, payload);
    } catch (err) {
      console.error('[SmartShuffleSimilar]', err);
      sendJSON(res, { ok: false, error: err.code || err.message, candidates: [], counts: { seeds: 0, raw: 0, returned: 0 } });
    }
    return;
  }
  // 发现层 2: "同艺人的其他歌"。用各源已有的搜索接口 + 艺人名精确匹配。
  if (pn === '/api/smart-shuffle/artist-more') {
    try {
      const limit = Math.max(1, Math.min(16, parseInt(url.searchParams.get('limit') || '6', 10) || 6));
      const artists = String(url.searchParams.get('artists') || '')
        .split('|').map((s) => s.trim()).filter(Boolean).slice(0, 4);
      const allowedSources = ['qq', 'kugou', 'qishui'];
      const sources = String(url.searchParams.get('sources') || 'qq,kugou,qishui')
        .split(',').map((s) => s.trim().toLowerCase())
        .filter((s) => allowedSources.indexOf(s) >= 0);
      if (!artists.length || !sources.length) {
        sendJSON(res, { ok: false, error: 'NO_ARTISTS', candidates: [], counts: { artists: 0, raw: 0, returned: 0 } });
        return;
      }
      const cacheKey = artists.join('|') + '|' + sources.join(',') + '|' + limit;
      const cached = smartShuffleArtistMoreCache.get(cacheKey);
      if (cached && Date.now() - cached.at < SMART_SHUFFLE_SIMILAR_TTL_MS) {
        sendJSON(res, cached.value);
        return;
      }
      const seen = new Set();
      const built = [];
      const artistStats = [];
      // 2 个艺人 × 3 个源 = 6 次搜索。**必须并发**: 串行实测冷启要 6 秒,
      // 用户点完按钮要等这么久才开播, 不可接受。
      const tasks = [];
      for (let i = 0; i < artists.length; i += 1) {
        for (let s = 0; s < sources.length; s += 1) tasks.push({ artist: artists[i], source: sources[s] });
      }
      const results = await Promise.all(tasks.map(async (task) => {
        let rows = [];
        try {
          if (task.source === 'qq') rows = (await handleQQSearch(task.artist, limit * 3, 0)) || [];
          else if (task.source === 'kugou') rows = (await handleKugouSearch(task.artist, limit * 3, kugouCookie, 0)) || [];
          else if (task.source === 'qishui') {
            const page = await handleQishuiSearch(task.artist, limit * 3, qishuiCookie, 0);
            rows = (page && Array.isArray(page.songs)) ? page.songs : [];
          }
        } catch (err) {
          rows = [];
        }
        return { artist: task.artist, source: task.source, rows: rows };
      }));
      results.forEach((item) => {
        const artist = item.artist;
        const source = item.source;
        const rows = Array.isArray(item.rows) ? item.rows : [];
        let kept = 0;
        rows.forEach((song) => {
          // 每个(艺人, 源)最多留 limit 首: 搜索一次能回 limit*3 条,
          // 全收会让发现池被一两个艺人灌满, 稀释掉别的候选。
          if (kept >= limit) return;
          const candidate = smartShuffleArtistMoreCandidate(song, artist, source);
          if (!candidate.id || !candidate.name || !candidate.artist) return;
          // 关键: 搜索会按"歌名"命中, 必须再按**艺人名**过滤, 否则会把同名歌混进来
          if (!smartShuffleArtistNameMatches(candidate.artist, artist)) return;
          const key = source + ':' + candidate.id;
          if (seen.has(key)) return;
          seen.add(key);
          built.push(candidate);
          kept += 1;
        });
        artistStats.push({ artist: artist, source: source, got: rows.length, kept: kept });
      });
      const payload = {
        ok: true,
        scoring: 'renderer',
        playabilityVerified: false,
        source: 'artist-search',
        artists: artistStats,
        counts: {
          artists: artists.length,
          raw: artistStats.reduce((n, item) => n + item.got, 0),
          returned: built.length,
        },
        candidates: built,
      };
      smartShuffleArtistMoreCacheSet(cacheKey, payload);
      sendJSON(res, payload);
    } catch (err) {
      console.error('[SmartShuffleArtistMore]', err);
      sendJSON(res, { ok: false, error: err.code || err.message, candidates: [], counts: { artists: 0, raw: 0, returned: 0 } });
    }
    return;
  }
  // ---------- 静态资源 ----------
  if (pn === '/favicon.ico') {
    serveStatic(res, path.join(__dirname, 'build', 'icon.ico'));
    return;
  }

  let filePath = pn === '/' ? '/index.html' : pn;
  filePath = path.join(__dirname, 'public', filePath);
  serveStatic(res, filePath);
});

server.listen(PORT, HOST, () => {
  console.log('======================================================');
  console.log(' 粒子音乐可视化 v2  →  http://localhost:' + PORT);
  console.log(' 登录态: ' + (userCookie ? '已登录(cookie已加载)' : '未登录'));
  console.log('======================================================');
});

server.clearAllLoginCredentials = clearAllRuntimeLoginCredentials;

module.exports = server;
