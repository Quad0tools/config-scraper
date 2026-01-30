/**
 * Network Config Scraper - Backend Server
 * Pulls configs from network devices (Cisco, Juniper, Palo Alto, Arista, UniFi)
 * Auto-commits to local git repo with meaningful diffs
 */

const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const { Client: SSHClient } = require('ssh2');
const simpleGit = require('simple-git');

// Load crypto helper (DPAPI encryption)
const crypto = require('./crypto.js');

const PORT = 3078;
const DIR = __dirname;
const DATA_DIR = path.join(DIR, 'data');
const CONFIGS_DIR = path.join(DIR, 'configs');

// Ensure directories exist
[DATA_DIR, CONFIGS_DIR].forEach(d => {
  if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true });
});

// Initialize git repo for configs
const git = simpleGit(CONFIGS_DIR);

async function initGit() {
  try {
    const isRepo = await git.checkIsRepo();
    if (!isRepo) {
      await git.init();
      await git.addConfig('user.name', 'Config Scraper');
      await git.addConfig('user.email', 'configscraper@sophia.local');
      console.log('Initialized git repo in configs/');
    }
  } catch (e) {
    console.error('Git init failed:', e.message);
  }
}
initGit();

// Prevent crashes
process.on('uncaughtException', err => {
  console.error('[uncaughtException]', err.message);
});
process.on('unhandledRejection', err => {
  console.error('[unhandledRejection]', err?.message || err);
});

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
};

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};

function readJSON(file, fallback) {
  const fp = path.join(DATA_DIR, file);
  try { return JSON.parse(fs.readFileSync(fp, 'utf8')); }
  catch { return fallback; }
}

function writeJSON(file, data) {
  const fp = path.join(DATA_DIR, file);
  fs.writeFileSync(fp, JSON.stringify(data, null, 2), 'utf8');
}

function parseBody(req) {
  return new Promise((resolve) => {
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      if (!body || !body.trim()) { resolve(null); return; }
      try { resolve(JSON.parse(body)); }
      catch { resolve(null); }
    });
    req.on('error', () => resolve(null));
  });
}

function json(res, status, data) {
  res.writeHead(status, { ...CORS, 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

// ───────────────────────────────────────────────────────────────
// Vendor-specific config fetchers
// ───────────────────────────────────────────────────────────────

const VENDOR_COMMANDS = {
  'cisco-ios': { cmd: 'show running-config', term: '#' },
  'cisco-nxos': { cmd: 'show running-config', term: '#' },
  'cisco-asa': { cmd: 'show running-config', term: '#' },
  'juniper': { cmd: 'show configuration | display set', term: '>' },
  'paloalto': { cmd: 'show config running', term: '>' },
  'arista': { cmd: 'show running-config', term: '#' },
  'generic': { cmd: 'show running-config', term: '#' },
};

// SSH-based config fetch
async function fetchSSHConfig(device) {
  return new Promise((resolve, reject) => {
    const conn = new SSHClient();
    let output = '';
    let resolved = false;
    
    const timeout = setTimeout(() => {
      if (!resolved) {
        resolved = true;
        conn.end();
        reject(new Error('SSH timeout (30s)'));
      }
    }, 30000);
    
    conn.on('ready', () => {
      const vendorConfig = VENDOR_COMMANDS[device.vendor] || VENDOR_COMMANDS.generic;
      
      conn.shell((err, stream) => {
        if (err) {
          clearTimeout(timeout);
          resolved = true;
          return reject(err);
        }
        
        stream.on('close', () => {
          clearTimeout(timeout);
          conn.end();
          if (!resolved) {
            resolved = true;
            // Clean up the output
            const cleaned = cleanConfig(output, device.vendor);
            resolve(cleaned);
          }
        });
        
        stream.on('data', (data) => {
          output += data.toString();
          
          // Check if we've received the full config
          if (output.includes('end\r\n') || output.includes('end\n') || 
              (output.length > 1000 && output.slice(-50).includes(vendorConfig.term))) {
            // Wait a bit for any trailing data
            setTimeout(() => {
              if (!resolved) {
                resolved = true;
                clearTimeout(timeout);
                stream.end();
                const cleaned = cleanConfig(output, device.vendor);
                resolve(cleaned);
              }
            }, 500);
          }
        });
        
        // Disable pagination and get config
        const cmds = [];
        if (device.vendor.startsWith('cisco')) {
          cmds.push('terminal length 0');
        } else if (device.vendor === 'juniper') {
          cmds.push('set cli screen-length 0');
        } else if (device.vendor === 'paloalto') {
          cmds.push('set cli pager off');
        } else if (device.vendor === 'arista') {
          cmds.push('terminal length 0');
        }
        cmds.push(vendorConfig.cmd);
        cmds.push('exit');
        
        // Send commands with delays
        let i = 0;
        const sendNext = () => {
          if (i < cmds.length) {
            stream.write(cmds[i] + '\n');
            i++;
            setTimeout(sendNext, 300);
          }
        };
        setTimeout(sendNext, 500);
      });
    });
    
    conn.on('error', (err) => {
      clearTimeout(timeout);
      if (!resolved) {
        resolved = true;
        reject(err);
      }
    });
    
    // Get decrypted credentials
    let password = device.password;
    if (device.passwordEncrypted) {
      try {
        password = crypto.decrypt(device.passwordEncrypted);
      } catch (e) {
        return reject(new Error('Failed to decrypt password'));
      }
    }
    
    conn.connect({
      host: device.host,
      port: device.port || 22,
      username: device.username,
      password: password,
      readyTimeout: 10000,
      algorithms: {
        kex: [
          'curve25519-sha256', 'curve25519-sha256@libssh.org',
          'ecdh-sha2-nistp256', 'ecdh-sha2-nistp384', 'ecdh-sha2-nistp521',
          'diffie-hellman-group-exchange-sha256', 'diffie-hellman-group14-sha256',
          'diffie-hellman-group14-sha1', 'diffie-hellman-group1-sha1'
        ]
      }
    });
  });
}

// UniFi API config fetch
async function fetchUniFiConfig(device) {
  return new Promise((resolve, reject) => {
    let apiKey = device.apiKey;
    if (device.apiKeyEncrypted) {
      try {
        apiKey = crypto.decrypt(device.apiKeyEncrypted);
      } catch (e) {
        return reject(new Error('Failed to decrypt API key'));
      }
    }
    
    const options = {
      hostname: device.host,
      port: device.port || 443,
      path: '/proxy/network/integration/v1/sites',
      method: 'GET',
      headers: {
        'X-API-KEY': apiKey,
        'Accept': 'application/json'
      },
      rejectUnauthorized: false
    };
    
    const req = https.request(options, (resp) => {
      let data = '';
      resp.on('data', chunk => { data += chunk; });
      resp.on('end', () => {
        try {
          const parsed = JSON.parse(data);
          // Format as readable config
          const config = formatUniFiConfig(parsed);
          resolve(config);
        } catch (e) {
          reject(new Error('Invalid JSON from UniFi'));
        }
      });
    });
    
    req.on('error', reject);
    req.setTimeout(15000, () => { req.destroy(); reject(new Error('UniFi API timeout')); });
    req.end();
  });
}

function formatUniFiConfig(data) {
  // Convert UniFi JSON to a readable text format
  const lines = [
    '! UniFi Controller Configuration Export',
    `! Generated: ${new Date().toISOString()}`,
    '!',
  ];
  
  if (data.data && Array.isArray(data.data)) {
    data.data.forEach(site => {
      lines.push(`! Site: ${site.name || site.id}`);
      lines.push(JSON.stringify(site, null, 2).split('\n').map(l => '! ' + l).join('\n'));
    });
  } else {
    lines.push(JSON.stringify(data, null, 2));
  }
  
  return lines.join('\n');
}

// Clean up config output (remove prompts, banners, etc)
function cleanConfig(raw, vendor) {
  let lines = raw.split('\n');
  
  // Remove login prompts and echoed commands
  const startIndex = lines.findIndex(l => 
    l.includes('Current configuration') || 
    l.includes('version ') ||
    l.includes('Building configuration') ||
    l.includes('set version') ||
    l.includes('hostname')
  );
  
  if (startIndex > 0) {
    lines = lines.slice(startIndex);
  }
  
  // Clean trailing prompts
  lines = lines.filter(l => !l.match(/^\s*[\w\-]+[#>]\s*$/));
  
  // Normalize line endings
  return lines.join('\n').replace(/\r/g, '').trim();
}

// Normalize config to consistent format
function normalizeConfig(config, vendor) {
  const lines = [];
  lines.push(`! Vendor: ${vendor}`);
  lines.push(`! Backup timestamp: ${new Date().toISOString()}`);
  lines.push('!');
  lines.push(config);
  return lines.join('\n');
}

// Save config and commit to git
async function saveAndCommitConfig(device, config) {
  const safeName = device.name.replace(/[^a-zA-Z0-9_-]/g, '_');
  const filename = `${safeName}.conf`;
  const filepath = path.join(CONFIGS_DIR, filename);
  
  const normalized = normalizeConfig(config, device.vendor);
  
  // Check if config changed
  let changed = true;
  if (fs.existsSync(filepath)) {
    const existing = fs.readFileSync(filepath, 'utf8');
    // Compare ignoring timestamp line
    const existingClean = existing.split('\n').slice(3).join('\n');
    const newClean = normalized.split('\n').slice(3).join('\n');
    changed = existingClean !== newClean;
  }
  
  fs.writeFileSync(filepath, normalized, 'utf8');
  
  if (changed) {
    try {
      await git.add(filename);
      const commitMsg = `Config backup: ${device.name} (${device.host}) - ${new Date().toISOString().slice(0,16)}`;
      await git.commit(commitMsg);
      console.log(`Committed config change for ${device.name}`);
      return { changed: true, message: commitMsg };
    } catch (e) {
      console.error('Git commit failed:', e.message);
      return { changed: true, message: 'Saved (git commit failed)' };
    }
  }
  
  return { changed: false, message: 'No changes detected' };
}

// Fetch config for a device
async function backupDevice(device) {
  console.log(`Backing up ${device.name} (${device.vendor})...`);
  
  let config;
  if (device.vendor === 'unifi') {
    config = await fetchUniFiConfig(device);
  } else {
    config = await fetchSSHConfig(device);
  }
  
  const result = await saveAndCommitConfig(device, config);
  return {
    ...result,
    configSize: config.length,
    timestamp: new Date().toISOString()
  };
}

// Get git diff for a device
async function getConfigDiff(deviceName) {
  const safeName = deviceName.replace(/[^a-zA-Z0-9_-]/g, '_');
  const filename = `${safeName}.conf`;
  
  try {
    // Get last 5 commits for this file
    const log = await git.log({ file: filename, maxCount: 5 });
    
    if (log.all.length < 2) {
      return { commits: log.all, diff: 'No previous version to compare' };
    }
    
    // Get diff between last two versions
    const diff = await git.diff([`${log.all[1].hash}..${log.all[0].hash}`, '--', filename]);
    
    return {
      commits: log.all.map(c => ({
        hash: c.hash.slice(0, 7),
        date: c.date,
        message: c.message
      })),
      diff: diff || 'No differences'
    };
  } catch (e) {
    return { commits: [], diff: 'Error getting diff: ' + e.message };
  }
}

// Get config content for a device
function getConfig(deviceName) {
  const safeName = deviceName.replace(/[^a-zA-Z0-9_-]/g, '_');
  const filepath = path.join(CONFIGS_DIR, `${safeName}.conf`);
  
  if (fs.existsSync(filepath)) {
    return fs.readFileSync(filepath, 'utf8');
  }
  return null;
}

// ───────────────────────────────────────────────────────────────
// HTTP Server
// ───────────────────────────────────────────────────────────────

const server = http.createServer(async (req, res) => {
  try {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, CORS);
      res.end();
      return;
    }

    const url = new URL(req.url, `http://${req.headers.host}`);
    const p = url.pathname;

    // ── API: Devices ──
    if (p === '/api/devices') {
      if (req.method === 'GET') {
        const devices = readJSON('devices.json', []);
        // Don't send passwords to client
        const safe = devices.map(d => ({
          ...d,
          password: undefined,
          passwordEncrypted: d.passwordEncrypted ? '***' : undefined,
          apiKey: undefined,
          apiKeyEncrypted: d.apiKeyEncrypted ? '***' : undefined,
          hasCredentials: !!(d.passwordEncrypted || d.apiKeyEncrypted)
        }));
        return json(res, 200, safe);
      }
      if (req.method === 'POST') {
        const device = await parseBody(req);
        if (!device || !device.name || !device.host || !device.vendor) {
          return json(res, 400, { error: 'Missing required fields' });
        }
        
        const devices = readJSON('devices.json', []);
        
        // Encrypt password if provided
        if (device.password) {
          device.passwordEncrypted = crypto.encrypt(device.password);
          delete device.password;
        }
        if (device.apiKey) {
          device.apiKeyEncrypted = crypto.encrypt(device.apiKey);
          delete device.apiKey;
        }
        
        device.id = device.id || Date.now().toString(36) + Math.random().toString(36).slice(2);
        device.created = new Date().toISOString();
        device.lastBackup = null;
        device.lastStatus = 'pending';
        
        // Update existing or add new
        const idx = devices.findIndex(d => d.id === device.id);
        if (idx >= 0) {
          devices[idx] = { ...devices[idx], ...device };
        } else {
          devices.push(device);
        }
        
        writeJSON('devices.json', devices);
        return json(res, 200, { ok: true, id: device.id });
      }
    }

    // ── API: Bulk Import Devices ──
    if (p === '/api/devices/bulk' && req.method === 'POST') {
      const data = await parseBody(req);
      if (!data || !data.ips || !data.vendor) {
        return json(res, 400, { error: 'Missing required fields (ips, vendor)' });
      }
      
      // Parse IPs - support comma, newline, or space separated
      const ipList = data.ips
        .split(/[\n,\s]+/)
        .map(ip => ip.trim())
        .filter(ip => ip && ip.match(/^[\d.]+$|^[\w\-.:]+$/));
      
      if (ipList.length === 0) {
        return json(res, 400, { error: 'No valid IPs found' });
      }
      
      const devices = readJSON('devices.json', []);
      const results = { added: 0, skipped: 0, errors: [] };
      
      // Encrypt credentials once for all devices
      let passwordEncrypted = null;
      let apiKeyEncrypted = null;
      
      if (data.password) {
        passwordEncrypted = crypto.encrypt(data.password);
      }
      if (data.apiKey) {
        apiKeyEncrypted = crypto.encrypt(data.apiKey);
      }
      
      for (const ip of ipList) {
        // Check if device already exists
        const exists = devices.some(d => d.host === ip);
        if (exists) {
          results.skipped++;
          continue;
        }
        
        // Auto-generate name from IP or use prefix
        const name = data.namePrefix 
          ? `${data.namePrefix}-${ip.replace(/\./g, '-')}` 
          : ip.replace(/\./g, '-');
        
        const device = {
          id: Date.now().toString(36) + Math.random().toString(36).slice(2),
          name: name,
          host: ip,
          port: data.port || 22,
          vendor: data.vendor,
          username: data.username || '',
          passwordEncrypted: passwordEncrypted,
          apiKeyEncrypted: apiKeyEncrypted,
          created: new Date().toISOString(),
          lastBackup: null,
          lastStatus: 'pending'
        };
        
        devices.push(device);
        results.added++;
      }
      
      writeJSON('devices.json', devices);
      return json(res, 200, { ok: true, ...results, total: ipList.length });
    }

    // ── API: Delete Device ──
    if (p.startsWith('/api/devices/') && req.method === 'DELETE') {
      const id = p.split('/')[3];
      let devices = readJSON('devices.json', []);
      devices = devices.filter(d => d.id !== id);
      writeJSON('devices.json', devices);
      return json(res, 200, { ok: true });
    }

    // ── API: Backup Device ──
    if (p.startsWith('/api/backup/') && req.method === 'POST') {
      const id = p.split('/')[3];
      const devices = readJSON('devices.json', []);
      const device = devices.find(d => d.id === id);
      
      if (!device) {
        return json(res, 404, { error: 'Device not found' });
      }
      
      try {
        const result = await backupDevice(device);
        
        // Update device status
        device.lastBackup = result.timestamp;
        device.lastStatus = 'success';
        device.lastMessage = result.message;
        writeJSON('devices.json', devices);
        
        return json(res, 200, result);
      } catch (e) {
        device.lastStatus = 'error';
        device.lastMessage = e.message;
        writeJSON('devices.json', devices);
        return json(res, 500, { error: e.message });
      }
    }

    // ── API: Get Config ──
    if (p.startsWith('/api/config/') && req.method === 'GET') {
      const id = p.split('/')[3];
      const devices = readJSON('devices.json', []);
      const device = devices.find(d => d.id === id);
      
      if (!device) {
        return json(res, 404, { error: 'Device not found' });
      }
      
      const config = getConfig(device.name);
      if (!config) {
        return json(res, 404, { error: 'No config backup found' });
      }
      
      return json(res, 200, { config });
    }

    // ── API: Get Diff ──
    if (p.startsWith('/api/diff/') && req.method === 'GET') {
      const id = p.split('/')[3];
      const devices = readJSON('devices.json', []);
      const device = devices.find(d => d.id === id);
      
      if (!device) {
        return json(res, 404, { error: 'Device not found' });
      }
      
      const diff = await getConfigDiff(device.name);
      return json(res, 200, diff);
    }

    // ── API: Backup All ──
    if (p === '/api/backup-all' && req.method === 'POST') {
      const devices = readJSON('devices.json', []);
      const results = [];
      
      for (const device of devices) {
        try {
          const result = await backupDevice(device);
          device.lastBackup = result.timestamp;
          device.lastStatus = 'success';
          device.lastMessage = result.message;
          results.push({ id: device.id, name: device.name, ...result });
        } catch (e) {
          device.lastStatus = 'error';
          device.lastMessage = e.message;
          results.push({ id: device.id, name: device.name, error: e.message });
        }
      }
      
      writeJSON('devices.json', devices);
      return json(res, 200, { results });
    }

    // ── API: Schedule (simple cron-like) ──
    if (p === '/api/schedule') {
      if (req.method === 'GET') {
        return json(res, 200, readJSON('schedule.json', { enabled: false, intervalHours: 24 }));
      }
      if (req.method === 'POST') {
        const schedule = await parseBody(req);
        writeJSON('schedule.json', schedule);
        return json(res, 200, { ok: true });
      }
    }

    // ── API: Git Log ──
    if (p === '/api/git-log' && req.method === 'GET') {
      try {
        const log = await git.log({ maxCount: 20 });
        return json(res, 200, log.all.map(c => ({
          hash: c.hash.slice(0, 7),
          date: c.date,
          message: c.message
        })));
      } catch (e) {
        return json(res, 500, { error: e.message });
      }
    }

    // ── Static Files ──
    const safePath = path.normalize(p).replace(/^(\.\.[\/\\])+/, '');
    let filePath = path.join(DIR, safePath === '/' || safePath === '\\' ? 'index.html' : safePath);

    if (!filePath.startsWith(DIR)) {
      res.writeHead(403, CORS);
      res.end('Forbidden');
      return;
    }

    fs.readFile(filePath, (err, data) => {
      if (err) {
        res.writeHead(404, CORS);
        res.end('Not found');
        return;
      }
      const ext = path.extname(filePath);
      const ct = MIME[ext] || 'application/octet-stream';
      res.writeHead(200, { ...CORS, 'Content-Type': ct });
      res.end(data);
    });

  } catch (err) {
    console.error('[request error]', err.message);
    try {
      res.writeHead(500, CORS);
      res.end(JSON.stringify({ error: 'Internal server error' }));
    } catch {}
  }
});

// Background scheduler
let schedulerInterval = null;
function startScheduler() {
  const schedule = readJSON('schedule.json', { enabled: false, intervalHours: 24 });
  
  if (schedulerInterval) {
    clearInterval(schedulerInterval);
    schedulerInterval = null;
  }
  
  if (schedule.enabled && schedule.intervalHours > 0) {
    const ms = schedule.intervalHours * 60 * 60 * 1000;
    console.log(`Scheduler enabled: every ${schedule.intervalHours} hours`);
    
    schedulerInterval = setInterval(async () => {
      console.log('Scheduled backup running...');
      const devices = readJSON('devices.json', []);
      
      for (const device of devices) {
        try {
          const result = await backupDevice(device);
          device.lastBackup = result.timestamp;
          device.lastStatus = 'success';
          device.lastMessage = result.message;
        } catch (e) {
          device.lastStatus = 'error';
          device.lastMessage = e.message;
        }
      }
      
      writeJSON('devices.json', devices);
      console.log('Scheduled backup complete');
    }, ms);
  }
}

// Check scheduler config every minute
setInterval(() => {
  startScheduler();
}, 60000);

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Config Scraper running on http://0.0.0.0:${PORT}`);
  console.log(`Configs dir: ${CONFIGS_DIR}`);
  console.log(`Data dir: ${DATA_DIR}`);
  startScheduler();
});
