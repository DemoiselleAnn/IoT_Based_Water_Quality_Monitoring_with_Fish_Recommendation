const http = require('http');
const fs = require('fs');
const path = require('path');

const host = process.env.HOST || '0.0.0.0';
const port = Number(process.env.PORT || 3000);
const root = __dirname;
const maxHistory = 1000;
const readings = [];
const settingsPath = path.join(root, 'aquasense-settings.json');
const fishInventoryPath = path.join(root, 'fish-inventory.json');

const defaultConfig = {
  temperatureRangeC: { min: 20, max: 30, ideal: 25, criticalMin: 20, criticalMax: 35 },
  turbidityRangeNTU: { clearMax: 25, moderateMax: 65 }
};

const fishSpecies = [
  { name: 'Guppy', preferredTemperature: { min: 22, max: 30 }, preferredTurbidity: { conditions: ['Clear'] }, description: 'A small, colorful freshwater aquarium fish.' },
  { name: 'Molly', preferredTemperature: { min: 24, max: 28 }, preferredTurbidity: { conditions: ['Clear'] }, description: 'A peaceful livebearing freshwater aquarium fish.' },
  { name: 'Betta', preferredTemperature: { min: 24, max: 28 }, preferredTurbidity: { conditions: ['Clear'] }, description: 'A freshwater fish known for its flowing fins.' },
  { name: 'Platy', preferredTemperature: { min: 21, max: 28 }, preferredTurbidity: { conditions: ['Clear'] }, description: 'A small, active livebearing freshwater fish.' },
  { name: 'Neon Tetra', preferredTemperature: { min: 21, max: 28 }, preferredTurbidity: { conditions: ['Clear'] }, description: 'A small schooling freshwater aquarium fish.' },
  { name: 'Swordtail', preferredTemperature: { min: 22, max: 30 }, preferredTurbidity: { conditions: ['Clear'] }, description: 'An active livebearing freshwater aquarium fish.' }
];

const loadSettings = () => {
  try {
    const saved = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
    return {
      temperatureRangeC: { ...defaultConfig.temperatureRangeC, ...(saved.temperatureRangeC || {}) },
      turbidityRangeNTU: { ...defaultConfig.turbidityRangeNTU, ...(saved.turbidityRangeNTU || {}) }
    };
  } catch {
    return JSON.parse(JSON.stringify(defaultConfig));
  }
};

let settings = loadSettings();

const loadFishInventory = () => {
  try {
    const saved = JSON.parse(fs.readFileSync(fishInventoryPath, 'utf8'));
    return Array.isArray(saved) ? saved.filter((fish) => fish && typeof fish.name === 'string' && Number.isInteger(fish.count) && fish.count >= 0) : [];
  } catch {
    return [];
  }
};
let fishInventory = loadFishInventory();

const getFishInventory = () => {
  const recommendedFish = fishSpecies.map((species) => {
    const stored = fishInventory.find((fish) => fish.name.toLowerCase() === species.name.toLowerCase());
    return {
      name: species.name,
      count: stored ? stored.count : 0,
      preferredTemperature: stored?.preferredTemperature || species.preferredTemperature,
      preferredWaterCondition: stored?.preferredWaterCondition || species.preferredTurbidity.conditions[0] || 'Not specified'
    };
  });
  const otherFish = fishInventory.filter((fish) => !fishSpecies.some((species) => species.name.toLowerCase() === fish.name.toLowerCase()));
  return [...recommendedFish, ...otherFish].sort((a, b) => a.name.localeCompare(b.name));
};

const addFishInventory = (payload) => {
  const name = String(payload.name || '').trim().replace(/\s+/g, ' ');
  const count = Number(payload.count);
  const minTemperature = Number(payload.preferredTemperatureMin);
  const maxTemperature = Number(payload.preferredTemperatureMax);
  const waterCondition = String(payload.preferredWaterCondition || '').trim();
  if (!name || name.length > 60) throw Object.assign(new Error('Enter a fish type with 1 to 60 characters.'), { status: 400 });
  if (!Number.isInteger(count) || count < 1 || count > 10000) throw Object.assign(new Error('Fish quantity must be a whole number from 1 to 10,000.'), { status: 400 });
  if (!Number.isFinite(minTemperature) || !Number.isFinite(maxTemperature) || minTemperature < 0 || maxTemperature > 50 || minTemperature >= maxTemperature) {
    throw Object.assign(new Error('Enter a valid preferred temperature range from 0°C to 50°C.'), { status: 400 });
  }
  if (!['Clear', 'Moderate', 'High'].includes(waterCondition)) throw Object.assign(new Error('Choose a preferred water condition.'), { status: 400 });
  const existing = fishInventory.find((fish) => fish.name.toLowerCase() === name.toLowerCase());
  if (existing) Object.assign(existing, { count: existing.count + count, preferredTemperature: { min: minTemperature, max: maxTemperature }, preferredWaterCondition: waterCondition });
  else fishInventory.push({ name, count, preferredTemperature: { min: minTemperature, max: maxTemperature }, preferredWaterCondition: waterCondition });
  fishInventory.sort((a, b) => a.name.localeCompare(b.name));
  fs.writeFileSync(fishInventoryPath, `${JSON.stringify(fishInventory, null, 2)}\n`, 'utf8');
  return fishInventory;
};

const editFishInventory = (name, payload) => {
  const normalizedName = String(name || '').trim().replace(/\s+/g, ' ');
  const nextName = String(payload.name || '').trim().replace(/\s+/g, ' ');
  const count = Number(payload.count);
  const minTemperature = Number(payload.preferredTemperatureMin);
  const maxTemperature = Number(payload.preferredTemperatureMax);
  const waterCondition = String(payload.preferredWaterCondition || '').trim();
  if (!Number.isInteger(count) || count < 0 || count > 10000) throw Object.assign(new Error('Fish quantity must be a whole number from 0 to 10,000.'), { status: 400 });
  if (!Number.isFinite(minTemperature) || !Number.isFinite(maxTemperature) || minTemperature < 0 || maxTemperature > 50 || minTemperature >= maxTemperature) {
    throw Object.assign(new Error('Enter a valid preferred temperature range from 0°C to 50°C.'), { status: 400 });
  }
  if (!['Clear', 'Moderate', 'High'].includes(waterCondition)) throw Object.assign(new Error('Choose a preferred water condition.'), { status: 400 });
  if (!nextName || nextName.length > 60) throw Object.assign(new Error('Enter a fish type with 1 to 60 characters.'), { status: 400 });
  const stored = fishInventory.find((fish) => fish.name.toLowerCase() === normalizedName.toLowerCase());
  const recommended = fishSpecies.find((fish) => fish.name.toLowerCase() === normalizedName.toLowerCase());
  if (!stored && !recommended) throw Object.assign(new Error('Fish type not found.'), { status: 404 });
  const nameTaken = fishInventory.some((fish) => fish.name.toLowerCase() !== normalizedName.toLowerCase() && fish.name.toLowerCase() === nextName.toLowerCase())
    || fishSpecies.some((fish) => fish.name.toLowerCase() !== normalizedName.toLowerCase() && fish.name.toLowerCase() === nextName.toLowerCase());
  if (nameTaken) throw Object.assign(new Error('That fish type already exists in the inventory.'), { status: 409 });
  const updated = { name: nextName, count, preferredTemperature: { min: minTemperature, max: maxTemperature }, preferredWaterCondition: waterCondition };
  if (stored) Object.assign(stored, updated);
  else fishInventory.push(updated);
  fishInventory.sort((a, b) => a.name.localeCompare(b.name));
  fs.writeFileSync(fishInventoryPath, `${JSON.stringify(fishInventory, null, 2)}\n`, 'utf8');
  return fishInventory;
};

const deleteFishInventory = (name) => {
  const normalizedName = String(name || '').trim().replace(/\s+/g, ' ');
  const index = fishInventory.findIndex((fish) => fish.name.toLowerCase() === normalizedName.toLowerCase());
  const recommended = fishSpecies.some((fish) => fish.name.toLowerCase() === normalizedName.toLowerCase());
  if (index < 0 && !recommended) throw Object.assign(new Error('Fish type not found.'), { status: 404 });
  if (index >= 0) fishInventory.splice(index, 1);
  fs.writeFileSync(fishInventoryPath, `${JSON.stringify(fishInventory, null, 2)}\n`, 'utf8');
  return fishInventory;
};

const validateSettings = (payload) => {
  const temperature = payload.temperatureRangeC || {};
  const turbidity = payload.turbidityRangeNTU || {};
  const values = [temperature.min, temperature.max, temperature.ideal, temperature.criticalMin, temperature.criticalMax, turbidity.clearMax, turbidity.moderateMax].map(Number);
  if (values.some((value) => !Number.isFinite(value))) throw Object.assign(new Error('All settings must be valid numbers.'), { status: 400 });
  const [min, max, ideal, criticalMin, criticalMax, clearMax, moderateMax] = values;
  if (!(criticalMin <= min && min <= ideal && ideal <= max && max <= criticalMax)) throw Object.assign(new Error('Temperature limits must follow critical minimum ≤ normal minimum ≤ ideal ≤ normal maximum ≤ critical maximum.'), { status: 400 });
  if (!(clearMax >= 0 && clearMax < moderateMax)) throw Object.assign(new Error('Turbidity limits must be zero or higher, with clear below moderate.'), { status: 400 });
  return { temperatureRangeC: { min, max, ideal, criticalMin, criticalMax }, turbidityRangeNTU: { clearMax, moderateMax } };
};

const saveSettings = (payload) => {
  settings = validateSettings(payload);
  fs.writeFileSync(settingsPath, `${JSON.stringify(settings, null, 2)}\n`, 'utf8');
  return settings;
};

const contentTypes = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.svg': 'image/svg+xml'
};

const send = (res, status, body, type = 'application/json; charset=utf-8') => {
  res.writeHead(status, {
    'Content-Type': type,
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    // Always revalidate so browsers pick up dashboard updates without a hard refresh.
    'Cache-Control': 'no-cache'
  });
  res.end(body);
};

const readBody = (req) => new Promise((resolve, reject) => {
  let body = '';
  req.on('data', (chunk) => {
    body += chunk;
    if (body.length > 1024 * 32) {
      reject(new Error('Request body too large'));
      req.destroy();
    }
  });
  req.on('end', () => resolve(body));
  req.on('error', reject);
});

const numberOrNull = (value) => {
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
};

const latestReading = () => readings.at(-1) || null;

const saveReading = (payload) => {
  const temperatureC = numberOrNull(payload.temperatureC);
  const turbidityNTU = numberOrNull(payload.turbidityNTU);
  if (temperatureC == null && turbidityNTU == null) {
    const error = new Error('temperatureC or turbidityNTU is required');
    error.status = 400;
    throw error;
  }

  const receivedAt = new Date().toISOString();
  const reading = {
    deviceId: String(payload.deviceId || 'aquasense-esp32'),
    temperatureC,
    turbidityNTU,
    turbidityRaw: numberOrNull(payload.turbidityRaw),
    turbidityVoltage: numberOrNull(payload.turbidityVoltage),
    temperatureStatus: payload.temperatureStatus || null,
    turbidityCondition: payload.turbidityCondition || null,
    receivedAt,
    connected: true
  };
  readings.push(reading);
  if (readings.length > maxHistory) readings.splice(0, readings.length - maxHistory);
  return reading;
};

const historyRecords = () => readings
  .filter((reading) => reading.temperatureC != null && reading.turbidityNTU != null)
  .map((reading) => ({
    timestamp: reading.receivedAt,
    temperature: reading.temperatureC,
    turbidity: reading.turbidityNTU,
    turbidity_condition: reading.turbidityCondition || undefined
  }));

const serveStatic = (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const routePath = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname);
  const filePath = path.resolve(root, `.${routePath}`);
  if (!filePath.startsWith(root)) {
    send(res, 403, 'Forbidden', 'text/plain; charset=utf-8');
    return;
  }
  fs.readFile(filePath, (error, data) => {
    if (error) {
      send(res, 404, 'Not found', 'text/plain; charset=utf-8');
      return;
    }
    send(res, 200, data, contentTypes[path.extname(filePath).toLowerCase()] || 'application/octet-stream');
  });
};

const server = http.createServer(async (req, res) => {
  if (req.method === 'OPTIONS') {
    send(res, 204, '');
    return;
  }

  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);

  try {
    if (req.method === 'GET' && url.pathname === '/config.js') {
      const config = {
        apiBaseUrl: '',
        ...settings,
        turbidityUnit: 'NTU',
        fishSpecies: fishSpecies.map((species) => {
          const stored = fishInventory.find((fish) => fish.name.toLowerCase() === species.name.toLowerCase());
          return stored ? {
            ...species,
            preferredTemperature: stored.preferredTemperature || species.preferredTemperature,
            preferredTurbidity: { conditions: [stored.preferredWaterCondition || species.preferredTurbidity.conditions[0]] }
          } : species;
        })
      };
      send(res, 200, `window.AQUASENSE_DEMO_MODE = false;\nwindow.AQUASENSE_CONFIG = ${JSON.stringify(config, null, 2)};\n`, 'text/javascript; charset=utf-8');
      return;
    }

    if (req.method === 'GET' && url.pathname === '/api/settings') {
      send(res, 200, JSON.stringify(settings));
      return;
    }

    if (req.method === 'GET' && url.pathname === '/api/fish-inventory') {
      const fish = getFishInventory();
      send(res, 200, JSON.stringify({ fish, total: fish.reduce((sum, item) => sum + item.count, 0) }));
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/fish-inventory') {
      const payload = JSON.parse(await readBody(req) || '{}');
      addFishInventory(payload);
      const fish = getFishInventory();
      send(res, 201, JSON.stringify({ ok: true, fish, total: fish.reduce((sum, item) => sum + item.count, 0) }));
      return;
    }

    if (url.pathname.startsWith('/api/fish-inventory/')) {
      const fishName = decodeURIComponent(url.pathname.slice('/api/fish-inventory/'.length));
      if (req.method === 'PUT') {
        const payload = JSON.parse(await readBody(req) || '{}');
        editFishInventory(fishName, payload);
        const fish = getFishInventory();
        send(res, 200, JSON.stringify({ ok: true, fish, total: fish.reduce((sum, item) => sum + item.count, 0) }));
        return;
      }
      if (req.method === 'DELETE') {
        deleteFishInventory(fishName);
        const fish = getFishInventory();
        send(res, 200, JSON.stringify({ ok: true, fish, total: fish.reduce((sum, item) => sum + item.count, 0) }));
        return;
      }
    }

    if (req.method === 'PUT' && url.pathname === '/api/settings') {
      const payload = JSON.parse(await readBody(req) || '{}');
      send(res, 200, JSON.stringify({ ok: true, settings: saveSettings(payload) }));
      return;
    }

    // Plain-text limits for the ESP32 so its LEDs and buzzer follow Admin Settings.
    if (req.method === 'GET' && url.pathname === '/api/device-config') {
      const temperature = settings.temperatureRangeC;
      const turbidity = settings.turbidityRangeNTU;
      send(res, 200, [
        `tempMin=${temperature.min}`,
        `tempMax=${temperature.max}`,
        `tempHot=${temperature.criticalMax}`,
        `clearMax=${turbidity.clearMax}`,
        `moderateMax=${turbidity.moderateMax}`
      ].join('\n') + '\n', 'text/plain; charset=utf-8');
      return;
    }

    if (req.method === 'GET' && url.pathname === '/api/reading') {
      send(res, 200, JSON.stringify(latestReading() || {}));
      return;
    }

    if (req.method === 'GET' && url.pathname === '/api/readings') {
      send(res, 200, JSON.stringify({
        latest: latestReading(),
        history: historyRecords(),
        note: 'ESP32 devices POST new readings to this URL. Browser GET requests show stored readings.'
      }));
      return;
    }

    if (req.method === 'GET' && url.pathname === '/api/history') {
      send(res, 200, JSON.stringify(historyRecords()));
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/readings') {
      const payload = JSON.parse(await readBody(req) || '{}');
      send(res, 201, JSON.stringify({ ok: true, reading: saveReading(payload) }));
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/reset') {
      readings.length = 0;
      send(res, 200, JSON.stringify({ ok: true }));
      return;
    }

    if (req.method === 'GET') {
      serveStatic(req, res);
      return;
    }

    send(res, 405, JSON.stringify({ error: 'Method not allowed' }));
  } catch (error) {
    send(res, error.status || 500, JSON.stringify({ error: error.message || 'Server error' }));
  }
});

server.listen(port, host, () => {
  console.log(`AquaSense dashboard running at http://localhost:${port}`);
  console.log(`ESP32 endpoint: http://<your-computer-ip>:${port}/api/readings`);
});
