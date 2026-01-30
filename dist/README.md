# Config Scraper

Automatically backup network device configurations with Git version control.

![Config Scraper Screenshot](https://netstatman.com/assets/config-scraper-screenshot.png)

## Features

- 🔄 **Auto Backup** - Schedule automatic config backups at any interval
- 📊 **Git Version Control** - Every config change is committed with timestamps and diffs
- 🔐 **Encrypted Credentials** - Device passwords stored securely using Windows DPAPI
- 📋 **Bulk Import** - Add dozens of devices at once with shared credentials
- 🌐 **Web Interface** - Clean, modern UI accessible from any browser
- 📈 **Diff Viewer** - Visual comparison of config changes

## Supported Vendors

- Cisco IOS
- Cisco NX-OS
- Cisco ASA
- Juniper
- Palo Alto
- Arista
- UniFi
- Generic SSH

## Installation

### Windows (Recommended)

1. Download the latest release from [Releases](https://github.com/Quad0tools/config-scraper/releases)
2. Extract to any folder
3. Run `config-scraper.exe`
4. Open http://localhost:3078 in your browser

### From Source

Requires Node.js 18+

```bash
git clone https://github.com/Quad0tools/config-scraper.git
cd config-scraper
npm install
npm start
```

## Usage

1. Open http://localhost:3078
2. Add devices (single or bulk import)
3. Click "Backup" to pull configs
4. View diffs in the web UI or check the `configs/` folder

## Configuration

Configs are stored in:
- `data/devices.json` - Device list (credentials encrypted)
- `configs/` - Git repository with config backups

## Security

- Credentials are encrypted using Windows DPAPI (only decryptable on your machine)
- Web interface binds to localhost by default
- No data leaves your network

## License

MIT

## Credits

Built by [Quad 0 Consulting](https://quad0.com)
