/**
 * DPAPI encryption/decryption for Windows
 * Encrypts data tied to the current user account
 */

const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');

/**
 * Encrypt data using Windows DPAPI (CurrentUser scope)
 * @param {string|Buffer} data - Data to encrypt
 * @returns {string} Base64-encoded encrypted data
 */
function encrypt(data) {
  const plaintext = Buffer.isBuffer(data) ? data.toString('utf8') : data;
  const b64Input = Buffer.from(plaintext, 'utf8').toString('base64');
  
  const ps = `[void][System.Reflection.Assembly]::LoadWithPartialName('System.Security'); $bytes = [Convert]::FromBase64String('${b64Input}'); $encrypted = [System.Security.Cryptography.ProtectedData]::Protect($bytes, $null, 'CurrentUser'); [Convert]::ToBase64String($encrypted)`;
  
  const result = execSync(`powershell -NoProfile -Command "${ps}"`, {
    encoding: 'utf8',
    windowsHide: true
  });
  
  return result.trim();
}

/**
 * Decrypt data using Windows DPAPI
 * @param {string} encryptedBase64 - Base64-encoded encrypted data
 * @returns {string} Decrypted plaintext
 */
function decrypt(encryptedBase64) {
  const ps = `[void][System.Reflection.Assembly]::LoadWithPartialName('System.Security'); $encrypted = [Convert]::FromBase64String('${encryptedBase64.trim()}'); $decrypted = [System.Security.Cryptography.ProtectedData]::Unprotect($encrypted, $null, 'CurrentUser'); [System.Text.Encoding]::UTF8.GetString($decrypted)`;
  
  const result = execSync(`powershell -NoProfile -Command "${ps}"`, {
    encoding: 'utf8',
    windowsHide: true
  });
  
  return result.trim();
}

/**
 * Encrypt a JSON config file and save as .enc
 * @param {string} configPath - Path to the plaintext JSON file
 * @param {boolean} deleteOriginal - Whether to delete the original file
 */
function encryptConfigFile(configPath, deleteOriginal = false) {
  const content = fs.readFileSync(configPath, 'utf8');
  const encrypted = encrypt(content);
  const encPath = configPath.replace(/\.json$/, '.enc');
  
  fs.writeFileSync(encPath, encrypted, 'utf8');
  console.log(`Encrypted: ${configPath} -> ${encPath}`);
  
  if (deleteOriginal) {
    fs.unlinkSync(configPath);
    console.log(`Deleted original: ${configPath}`);
  }
  
  return encPath;
}

/**
 * Load and decrypt a config file
 * @param {string} configName - Config name without extension (e.g., 'm365-config')
 * @param {string} dir - Directory containing the config
 * @returns {object} Parsed JSON config
 */
function loadConfig(configName, dir = __dirname) {
  const encPath = path.join(dir, `${configName}.enc`);
  const jsonPath = path.join(dir, `${configName}.json`);
  
  // Prefer encrypted version
  if (fs.existsSync(encPath)) {
    const encrypted = fs.readFileSync(encPath, 'utf8');
    const decrypted = decrypt(encrypted);
    return JSON.parse(decrypted);
  }
  
  // Fall back to plaintext (for migration)
  if (fs.existsSync(jsonPath)) {
    console.warn(`Warning: Loading unencrypted config: ${jsonPath}`);
    return JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
  }
  
  throw new Error(`Config not found: ${configName}`);
}

/**
 * Save and encrypt a config file
 * @param {string} configName - Config name without extension
 * @param {object} config - Config object to save
 * @param {string} dir - Directory to save to
 */
function saveConfig(configName, config, dir = __dirname) {
  const content = JSON.stringify(config, null, 2);
  const encrypted = encrypt(content);
  const encPath = path.join(dir, `${configName}.enc`);
  
  fs.writeFileSync(encPath, encrypted, 'utf8');
  return encPath;
}

module.exports = {
  encrypt,
  decrypt,
  encryptConfigFile,
  loadConfig,
  saveConfig
};

// CLI usage: node crypto.js encrypt <file.json>
if (require.main === module) {
  const [,, cmd, ...args] = process.argv;
  
  if (cmd === 'encrypt' && args[0]) {
    encryptConfigFile(args[0], args.includes('--delete'));
  } else if (cmd === 'decrypt' && args[0]) {
    const encrypted = fs.readFileSync(args[0], 'utf8');
    console.log(decrypt(encrypted));
  } else if (cmd === 'encrypt-all') {
    const dir = __dirname;
    const configs = ['m365-config.json', 'hudu-config.json', 'unifi-config.json'];
    configs.forEach(f => {
      const p = path.join(dir, f);
      if (fs.existsSync(p)) {
        encryptConfigFile(p, args.includes('--delete'));
      }
    });
  } else {
    console.log('Usage:');
    console.log('  node crypto.js encrypt <file.json> [--delete]');
    console.log('  node crypto.js encrypt-all [--delete]');
    console.log('  node crypto.js decrypt <file.enc>');
  }
}
