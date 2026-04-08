const express = require('express');
const multer = require('multer');
const archiver = require('archiver');
const { v4: uuidv4 } = require('uuid');
const path = require('path');
const fs = require('fs');

const app = express();
const PORT = process.env.PORT || 3000;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'admin1234';

const DATA_FILE = path.join(__dirname, 'data', 'files.json');
const UPLOAD_DIR = path.join(__dirname, 'uploads');

// Ensure directories exist
if (!fs.existsSync(UPLOAD_DIR)) fs.mkdirSync(UPLOAD_DIR, { recursive: true });
if (!fs.existsSync(path.dirname(DATA_FILE))) fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
if (!fs.existsSync(DATA_FILE)) fs.writeFileSync(DATA_FILE, JSON.stringify([]));

// Multer storage config
const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, UPLOAD_DIR),
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname);
    cb(null, uuidv4() + ext);
  }
});
const upload = multer({
  storage,
  limits: { fileSize: 500 * 1024 * 1024 } // 500MB
});

// Helpers
function readData() {
  try {
    return JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
  } catch {
    return [];
  }
}

function writeData(data) {
  fs.writeFileSync(DATA_FILE, JSON.stringify(data, null, 2));
}

function formatBytes(bytes) {
  if (bytes === 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i];
}

// Middleware
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// Admin auth middleware
function adminAuth(req, res, next) {
  const token = req.headers['x-admin-token'] || req.query.token;
  if (token !== ADMIN_PASSWORD) {
    return res.status(401).json({ error: '인증이 필요합니다.' });
  }
  next();
}

// ── Public API ──────────────────────────────────────────────

// GET /api/files - list all files
app.get('/api/files', (req, res) => {
  const files = readData();
  res.json(files);
});

// GET /api/download/:id - download single file
app.get('/api/download/:id', (req, res) => {
  const files = readData();
  const file = files.find(f => f.id === req.params.id);
  if (!file) return res.status(404).json({ error: '파일을 찾을 수 없습니다.' });

  const filePath = path.join(UPLOAD_DIR, file.storedName);
  if (!fs.existsSync(filePath)) return res.status(404).json({ error: '파일이 존재하지 않습니다.' });

  // Update download count
  file.downloadCount = (file.downloadCount || 0) + 1;
  writeData(files);

  res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(file.originalName)}`);
  res.setHeader('Content-Type', 'application/octet-stream');
  res.sendFile(filePath);
});

// POST /api/download/bulk - download multiple files as zip
app.post('/api/download/bulk', express.json(), (req, res) => {
  const { ids } = req.body;
  if (!ids || !ids.length) return res.status(400).json({ error: '파일을 선택하세요.' });

  const files = readData();
  const selected = files.filter(f => ids.includes(f.id));
  if (!selected.length) return res.status(404).json({ error: '파일을 찾을 수 없습니다.' });

  // If single file, direct download
  if (selected.length === 1) {
    const file = selected[0];
    const filePath = path.join(UPLOAD_DIR, file.storedName);
    if (!fs.existsSync(filePath)) return res.status(404).json({ error: '파일이 존재하지 않습니다.' });
    file.downloadCount = (file.downloadCount || 0) + 1;
    writeData(files);
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(file.originalName)}`);
    res.setHeader('Content-Type', 'application/octet-stream');
    return res.sendFile(filePath);
  }

  // Multiple files → zip
  res.setHeader('Content-Disposition', 'attachment; filename="download.zip"');
  res.setHeader('Content-Type', 'application/zip');

  const archive = archiver('zip', { zlib: { level: 6 } });
  archive.on('error', err => { if (!res.headersSent) res.status(500).end(); });
  archive.pipe(res);

  for (const file of selected) {
    const filePath = path.join(UPLOAD_DIR, file.storedName);
    if (fs.existsSync(filePath)) {
      archive.file(filePath, { name: file.originalName });
      file.downloadCount = (file.downloadCount || 0) + 1;
    }
  }
  writeData(files);
  archive.finalize();
});

// ── Admin API ───────────────────────────────────────────────

// POST /api/admin/login - verify password
app.post('/api/admin/login', (req, res) => {
  const { password } = req.body;
  if (password === ADMIN_PASSWORD) {
    res.json({ token: ADMIN_PASSWORD });
  } else {
    res.status(401).json({ error: '비밀번호가 틀렸습니다.' });
  }
});

// POST /api/admin/upload - upload file(s)
app.post('/api/admin/upload', adminAuth, upload.array('files', 20), (req, res) => {
  if (!req.files || !req.files.length) return res.status(400).json({ error: '파일을 선택하세요.' });

  const files = readData();
  const category = req.body.category || '일반';
  const description = req.body.description || '';
  const now = new Date().toISOString();

  const newFiles = req.files.map(f => ({
    id: uuidv4(),
    originalName: Buffer.from(f.originalname, 'latin1').toString('utf8'),
    storedName: f.filename,
    size: f.size,
    sizeFormatted: formatBytes(f.size),
    category,
    description,
    uploadedAt: now,
    downloadCount: 0
  }));

  files.push(...newFiles);
  writeData(files);
  res.json({ success: true, files: newFiles });
});

// DELETE /api/admin/files/:id - delete file
app.delete('/api/admin/files/:id', adminAuth, (req, res) => {
  const files = readData();
  const idx = files.findIndex(f => f.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error: '파일을 찾을 수 없습니다.' });

  const file = files[idx];
  const filePath = path.join(UPLOAD_DIR, file.storedName);
  if (fs.existsSync(filePath)) fs.unlinkSync(filePath);

  files.splice(idx, 1);
  writeData(files);
  res.json({ success: true });
});

// DELETE /api/admin/files/bulk - delete multiple files
app.post('/api/admin/files/delete-bulk', adminAuth, (req, res) => {
  const { ids } = req.body;
  if (!ids || !ids.length) return res.status(400).json({ error: '파일을 선택하세요.' });

  let files = readData();
  const toDelete = files.filter(f => ids.includes(f.id));

  for (const file of toDelete) {
    const filePath = path.join(UPLOAD_DIR, file.storedName);
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  }

  files = files.filter(f => !ids.includes(f.id));
  writeData(files);
  res.json({ success: true, deleted: toDelete.length });
});

// PUT /api/admin/files/:id - update file metadata
app.put('/api/admin/files/:id', adminAuth, (req, res) => {
  const files = readData();
  const file = files.find(f => f.id === req.params.id);
  if (!file) return res.status(404).json({ error: '파일을 찾을 수 없습니다.' });

  const { category, description } = req.body;
  if (category !== undefined) file.category = category;
  if (description !== undefined) file.description = description;

  writeData(files);
  res.json({ success: true, file });
});

// ── Program download ────────────────────────────────────────

// GET /download-app - download the entire program as a ZIP
app.get('/download-app', (req, res) => {
  res.setHeader('Content-Disposition', 'attachment; filename="file-download-board.zip"');
  res.setHeader('Content-Type', 'application/zip');

  const archive = archiver('zip', { zlib: { level: 6 } });
  archive.on('error', err => { if (!res.headersSent) res.status(500).end(); });
  archive.pipe(res);

  const root = __dirname;

  // Source files
  archive.file(path.join(root, 'server.js'), { name: 'server.js' });
  archive.file(path.join(root, 'package.json'), { name: 'package.json' });

  // Public folder
  archive.directory(path.join(root, 'public'), 'public');

  // Empty data/uploads placeholder
  archive.append('[]', { name: 'data/files.json' });
  archive.append('', { name: 'uploads/.gitkeep' });

  // Windows start script
  archive.append(
    '@echo off\r\necho 파일 다운로드 게시판 설치 및 시작\r\nwhere node >nul 2>&1 || (echo Node.js가 설치되어 있지 않습니다. https://nodejs.org 에서 설치하세요. & pause & exit)\r\nnpm install\r\necho.\r\necho 서버 시작: http://localhost:3000\r\necho 관리자:   http://localhost:3000/admin.html  (비밀번호: admin1234)\r\necho.\r\nnode server.js\r\npause\r\n',
    { name: 'start.bat' }
  );

  // Mac/Linux start script
  archive.append(
    '#!/bin/bash\necho "파일 다운로드 게시판 설치 및 시작"\ncommand -v node >/dev/null 2>&1 || { echo "Node.js가 설치되어 있지 않습니다. https://nodejs.org 에서 설치하세요."; exit 1; }\nnpm install\necho ""\necho "서버 시작: http://localhost:3000"\necho "관리자:   http://localhost:3000/admin.html  (비밀번호: admin1234)"\necho ""\nnode server.js\n',
    { name: 'start.sh' }
  );

  // README
  archive.append(
    '# 파일 다운로드 게시판\n\n## 실행 방법\n\n### Windows\n`start.bat` 더블클릭\n\n### Mac / Linux\n```bash\nchmod +x start.sh\n./start.sh\n```\n\n### 수동 실행\n```bash\nnpm install\nnode server.js\n```\n\n## 접속\n- 게시판: http://localhost:3000\n- 관리자: http://localhost:3000/admin.html\n- 기본 관리자 비밀번호: `admin1234`\n- 비밀번호 변경: 환경변수 `ADMIN_PASSWORD` 설정\n\n## 요구사항\n- Node.js 16 이상 (https://nodejs.org)\n',
    { name: 'README.md' }
  );

  archive.finalize();
});

// ── Start server ────────────────────────────────────────────
app.listen(PORT, () => {
  console.log(`\n파일 다운로드 게시판 서버 시작`);
  console.log(`접속 주소: http://localhost:${PORT}`);
  console.log(`관리자 페이지: http://localhost:${PORT}/admin.html`);
  console.log(`관리자 비밀번호: ${ADMIN_PASSWORD}`);
  console.log(`(환경변수 ADMIN_PASSWORD로 변경 가능)\n`);
});
