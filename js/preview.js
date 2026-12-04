// js/preview.js
const CODIUM_FILE_PREFIX = '@codium-file/';

function getModeForFilename(filename) {
const lower = String(filename || '').toLowerCase();
if (lower.endsWith('.js') || lower.endsWith('.mjs') || lower.endsWith('.cjs')) return 'javascript';
if (lower.endsWith('.json')) return { name: 'javascript', json: true };
if (lower.endsWith('.html') || lower.endsWith('.htm')) return 'htmlmixed';
if (lower.endsWith('.css')) return 'css';
if (lower.endsWith('.xml') || lower.endsWith('.svg')) return 'xml';
return 'text/plain';
}

function resolveInjections(code, processingStack = new Set()) {
const injectionRegex = /\/\/\s*<<"([^"]+)"/g;
return code.replace(injectionRegex, (match, path) => {
const trimmedPath = path.trim();
if (processingStack.has(trimmedPath)) {
const errorMsg = `Circular dependency detected: ${[...processingStack, trimmedPath].join(' -> ')}`;
logToConsole('error', errorMsg);
return `console.error(${JSON.stringify(errorMsg)});`;
}
const fileData = files[trimmedPath];
if (!fileData) {
return '';
}
let injectedContent;
if (fileData.isBinary) {
try {
const decompressed = pako.ungzip(fileData.content);
injectedContent = new TextDecoder('utf-8', { fatal: false }).decode(decompressed);
} catch (e) {
const errorMsg = `Injection error processing binary file "${trimmedPath}": ${e.message}`;
logToConsole('error', errorMsg);
return `console.error(${JSON.stringify(errorMsg)});`;
}
} else {
injectedContent = fileData.code;
}
processingStack.add(trimmedPath);
const resolvedInjectedContent = resolveInjections(injectedContent, processingStack);
processingStack.delete(trimmedPath);
return resolvedInjectedContent;
});
}

function getMimeTypeForPath(path) {
const lower = String(path || '').toLowerCase();
if (lower.endsWith('.js') || lower.endsWith('.mjs') || lower.endsWith('.cjs')) return 'application/javascript;charset=utf-8';
if (lower.endsWith('.json')) return 'application/json;charset=utf-8';
if (lower.endsWith('.css')) return 'text/css;charset=utf-8';
if (lower.endsWith('.html') || lower.endsWith('.htm')) return 'text/html;charset=utf-8';
if (lower.endsWith('.svg')) return 'image/svg+xml;charset=utf-8';
if (lower.endsWith('.xml')) return 'application/xml;charset=utf-8';
if (lower.endsWith('.wasm')) return 'application/wasm';
return 'text/plain;charset=utf-8';
}

function normalizeProjectPath(rawPath) {
let s = String(rawPath || '');
try { s = decodeURIComponent(s); } catch (e) {}
const out = [];
const parts = s.split('/');
for (let i = 0; i < parts.length; i++) {
const seg = parts[i];
if (!seg || seg === '.') continue;
if (seg === '..') out.pop();
else out.push(seg);
}
return out.join('/');
}

function resolveAttrToProjectPath(raw) {
if (!raw) return null;
let s = String(raw).trim();
if (!s || s.startsWith('#') || s.startsWith('//')) return null;
if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(s)) return null;
s = s.split('#')[0].split('?')[0];
if (files[s]) return s;
const norm = normalizeProjectPath(s);
return files[norm] ? norm : null;
}

function resolveProjectSpecifier(spec, importerPath) {
if (!spec) return null;
const s0 = String(spec);
if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(s0)) return null;
if (s0.startsWith('#') || s0.startsWith('//')) return null;
if (s0.startsWith(CODIUM_FILE_PREFIX)) return null;
if (!(s0.startsWith('./') || s0.startsWith('../') || s0.startsWith('/'))) return null;
let s = s0.split('#')[0].split('?')[0];
try { s = decodeURIComponent(s); } catch (e) {}
const dirParts = (importerPath && importerPath.indexOf('/') > -1) ? importerPath.split('/').slice(0, -1) : [];
const baseParts = s.startsWith('/') ? [] : dirParts;
const out = [];
const parts = baseParts.concat(s.split('/'));
for (let i = 0; i < parts.length; i++) {
const seg = parts[i];
if (!seg || seg === '.') continue;
if (seg === '..') out.pop();
else out.push(seg);
}
const p = out.join('/');
return files[p] ? p : null;
}

function rewriteModuleSpecifiers(code, importerPath) {
if (!code) return code;
const mapSpec = (spec) => {
const resolved = resolveProjectSpecifier(spec, importerPath);
return resolved ? CODIUM_FILE_PREFIX + resolved : null;
};
code = code.replace(/(^|[\s;{}()])(import|export)(\s[^'";]*?\sfrom\s*|\s*)(['"])([^'"\n]+)\4/g,
(m, pre, kw, mid, quote, spec) => {
const mapped = mapSpec(spec);
return mapped ? pre + kw + mid + quote + mapped + quote : m;
});
code = code.replace(/\bimport\s*\(\s*(['"])([^'"\n]+)\1\s*\)/g, (m, quote, spec) => {
const mapped = mapSpec(spec);
return mapped ? `import(${quote}${mapped}${quote})` : m;
});
code = code.replace(/\bimport\s*\(\s*`([^`$\n]+)`\s*\)/g, (m, spec) => {
const mapped = mapSpec(spec);
return mapped ? 'import(`' + mapped + '`)' : m;
});
code = code.replace(/new\s+URL\(\s*(['"])([^'"\n]+)\1\s*,\s*import\.meta\.url\s*\)/g, (m, quote, spec) => {
const resolved = resolveProjectSpecifier(spec, importerPath);
return resolved ? `new URL(${quote}${resolved}${quote}, document.baseURI)` : m;
});
return code;
}

function escapeScriptContent(code) {
return String(code).replace(/<\/script/gi, '<\\/script');
}

function buildPreviewRuntimeScript(filePathToBlobUrl) {
const fileMapJson = JSON.stringify(filePathToBlobUrl).replace(/</g, '\\u003c');
return `
(function() {
const fileMap = ${fileMapJson};
const baseHref = document.baseURI || window.location.href;
let baseOrigin = 'null';
try { baseOrigin = new URL(baseHref).origin; } catch (e) {}
function normalizePath(p) {
try { p = decodeURIComponent(p); } catch (e) {}
const out = [];
const parts = String(p).split('/');
for (let i = 0; i < parts.length; i++) {
const seg = parts[i];
if (!seg || seg === '.') continue;
if (seg === '..') out.pop();
else out.push(seg);
}
return out.join('/');
}
function getProjectPath(url) {
const urlStr = String(url);
if (fileMap[urlStr]) return urlStr;
try {
const resolved = new URL(urlStr, baseHref);
if (resolved.origin === baseOrigin) {
const raw = resolved.pathname.replace(/^\\/+/, '');
if (fileMap[raw]) return raw;
const norm = normalizePath(raw);
if (fileMap[norm]) return norm;
}
} catch (e) {}
const norm = normalizePath(urlStr.split('#')[0].split('?')[0]);
if (fileMap[norm]) return norm;
return null;
}
function mapUrl(url) {
const p = getProjectPath(url);
return (p && fileMap[p]) ? fileMap[p] : url;
}
const originalFetch = window.fetch;
window.fetch = function(input, init) {
try {
if (input instanceof Request) {
const mapped = mapUrl(input.url);
if (mapped !== input.url) {
return originalFetch.call(window, new Request(mapped, input), init);
}
return originalFetch.call(window, input, init);
}
return originalFetch.call(window, mapUrl(input), init);
} catch (e) {
return originalFetch.apply(window, arguments);
}
};
const originalXHROpen = XMLHttpRequest.prototype.open;
XMLHttpRequest.prototype.open = function(method, url, ...rest) {
return originalXHROpen.call(this, method, mapUrl(String(url)), ...rest);
};
function patchSrc(proto) {
const desc = Object.getOwnPropertyDescriptor(proto, 'src');
if (!desc || !desc.set) return;
Object.defineProperty(proto, 'src', {
...desc,
set(url) { return desc.set.call(this, mapUrl(String(url))); }
});
}
patchSrc(HTMLImageElement.prototype);
patchSrc(HTMLScriptElement.prototype);
patchSrc(HTMLMediaElement.prototype);
const linkDesc = Object.getOwnPropertyDescriptor(HTMLLinkElement.prototype, 'href');
if (linkDesc && linkDesc.set) {
Object.defineProperty(HTMLLinkElement.prototype, 'href', {
...linkDesc,
set(url) { return linkDesc.set.call(this, mapUrl(String(url))); }
});
}
})();
`;
}

function buildPreviewErrorHandlers() {
return `
window.onerror = (m, s, l, c, e) => { window.parent.postMessage({ type: 'error', content: 'Error: ' + m }, '*'); return true; };
const oL = console.log; console.log = (...a) => { window.parent.postMessage({ type: 'log', content: a.join(' ') }, '*'); oL.apply(console, a); };
const oE = console.error; console.error = (...a) => { window.parent.postMessage({ type: 'error', content: a.join(' ') }, '*'); oE.apply(console, a); };
window.addEventListener('unhandledrejection', e => {
const r = e.reason;
window.parent.postMessage({ type: 'error', content: 'Error: ' + (r && r.message ? r.message : String(r)) }, '*');
});
window.addEventListener('beforeunload', e => e.stopImmediatePropagation());
`;
}

function updateScene() {
blobUrls.forEach(url => URL.revokeObjectURL(url));
blobUrls.length = 0;
if (!isPreviewMode && activeFilePath && files[activeFilePath] && !files[activeFilePath].isBinary) {
files[activeFilePath].code = editor.getValue();
}
const filePathToBlobUrl = {};
const processedTextCode = {};
for (const path in files) {
if (!files.hasOwnProperty(path)) continue;
const fileData = files[path];
let blob;
if (fileData.isBinary) {
try {
const decompressed = pako.ungzip(fileData.content);
blob = new Blob([decompressed], { type: fileData.mimeType });
} catch (e) {
console.error(`Error processing binary file ${path}:`, e);
continue;
}
} else {
let content = resolveInjections(fileData.code || '', new Set([path]));
const lowerPath = path.toLowerCase();
if (lowerPath.endsWith('.js') || lowerPath.endsWith('.mjs')) {
content = rewriteModuleSpecifiers(content, path);
}
processedTextCode[path] = content;
blob = new Blob([content], { type: getMimeTypeForPath(path) });
}
const url = URL.createObjectURL(blob);
blobUrls.push(url);
filePathToBlobUrl[path] = url;
}
const indexHtmlPath = Object.keys(files).find(key => key.toLowerCase() === 'index.html');
let htmlCode;
if (indexHtmlPath && files[indexHtmlPath]) {
htmlCode = resolveInjections(files[indexHtmlPath].code || '', new Set([indexHtmlPath]));
} else {
htmlCode = '<p style="color:red;">Error: index.html not found.</p>';
}
const doc = new DOMParser().parseFromString(htmlCode, 'text/html');
const allScripts = Array.from(doc.querySelectorAll('script'));
allScripts.forEach(tag => {
if ((tag.getAttribute('type') || '').trim().toLowerCase() !== 'module') return;
if (tag.hasAttribute('src')) {
const p = resolveAttrToProjectPath(tag.getAttribute('src'));
if (p && processedTextCode[p] !== undefined) {
tag.removeAttribute('src');
tag.textContent = escapeScriptContent(processedTextCode[p]) + '\n//# sourceURL=' + p;
}
} else {
tag.textContent = escapeScriptContent(rewriteModuleSpecifiers(tag.textContent, ''));
}
});
const tagsAndAttributes = {
'script': 'src',
'link[rel="stylesheet"]': 'href',
'link[rel="modulepreload"]': 'href',
'link[rel="preload"]': 'href',
'img': 'src',
'audio': 'src',
'video': 'src',
'source': 'src',
'embed': 'src',
'object': 'data',
'a': 'href'
};
for (const selector in tagsAndAttributes) {
const attrName = tagsAndAttributes[selector];
doc.querySelectorAll(selector).forEach(tag => {
const p = resolveAttrToProjectPath(tag.getAttribute(attrName));
if (p && filePathToBlobUrl[p]) {
tag.setAttribute(attrName, filePathToBlobUrl[p]);
}
});
}
const baseHref = document.baseURI || location.href;
const virtualImports = {};
for (const path in filePathToBlobUrl) {
const url = filePathToBlobUrl[path];
virtualImports[CODIUM_FILE_PREFIX + path] = url;
virtualImports[path] = url;
virtualImports['/' + path] = url;
try {
virtualImports[new URL(path, baseHref).href] = url;
} catch (e) {}
}
let userMapScript = null;
for (const s of doc.querySelectorAll('script')) {
if ((s.getAttribute('type') || '').trim().toLowerCase() === 'importmap') {
if (!s.hasAttribute('src')) {
userMapScript = s;
break;
}
}
}
const mergedMap = { imports: { ...virtualImports } };
if (userMapScript) {
try {
const parsed = JSON.parse(userMapScript.textContent || '{}');
if (parsed && typeof parsed === 'object') {
if (parsed.imports && typeof parsed.imports === 'object') {
Object.assign(mergedMap.imports, parsed.imports);
}
if (parsed.scopes && typeof parsed.scopes === 'object') {
mergedMap.scopes = parsed.scopes;
}
}
} catch (e) {
console.error('Invalid import map JSON in index.html:', e);
}
}
const mapScript = userMapScript || doc.createElement('script');
mapScript.setAttribute('type', 'importmap');
mapScript.textContent = JSON.stringify(mergedMap).replace(/</g, '\\u003c');
doc.head.insertBefore(mapScript, doc.head.firstChild);
const loaderScript = doc.createElement('script');
loaderScript.textContent = buildPreviewRuntimeScript(filePathToBlobUrl);
doc.head.insertBefore(loaderScript, mapScript.nextSibling);
if (!isPreviewMode) {
const errorScript = doc.createElement('script');
errorScript.textContent = buildPreviewErrorHandlers();
doc.head.insertBefore(errorScript, mapScript.nextSibling);
}
scene.srcdoc = '<!DOCTYPE html>' + doc.documentElement.outerHTML;
}
