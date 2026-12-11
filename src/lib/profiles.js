'use strict';

// Maps Fujifilm film simulations to Adobe's camera-matching profiles.
// Most are plain camera profiles referenced by name. Classic Neg, Nostalgic
// Neg, Bleach Bypass and Sepia ship as "look" profiles (XMP files built on
// Camera PROVIA/Standard), so their definition is read from Lightroom itself.

const fs = require('node:fs');
const path = require('node:path');
const { XMLParser } = require('fast-xml-parser');

const LOOK_PROFILE_DIRS = [
  '/Applications/Adobe Lightroom Classic/Adobe Lightroom Classic.app/Contents/Resources/Settings/Adobe/Profiles/Camera/Fujifilm',
  '/Library/Application Support/Adobe/CameraRaw/Settings/Adobe/Profiles/Camera/Fujifilm',
];

// Names as spelled in Lightroom Classic's Camera Raw engine (CameraRaw.lrtoolkit).
const CAMERA_PROFILES = {
  provia: 'Camera PROVIA/Standard',
  velvia: 'Camera Velvia/Vivid',
  astia: 'Camera ASTIA/Soft',
  classicChrome: 'Camera CLASSIC CHROME',
  proNegHi: 'Camera Pro Neg Hi',
  proNegStd: 'Camera Pro Neg Std',
  eterna: 'Camera ETERNA/Cinema',
  acros: 'Camera ACROS',
  monochrome: 'Camera MONOCHROME',
  realaAce: 'Camera REALA ACE',
};

// Filtered monochrome profiles, e.g. "Camera ACROS+R Filter".
const FILTERED_PREFIX = { acros: 'Camera ACROS', monochrome: 'Camera Monochrome' };

const LOOK_PROFILES = {
  classicNeg: 'Camera CLASSIC Neg',
  nostalgicNeg: 'Camera NOSTALGIC Neg',
  bleachBypass: 'Camera BLEACH BYPASS',
  sepia: 'Camera Sepia',
};

const FALLBACK_PROFILE = 'Adobe Standard';

const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '', parseAttributeValue: false });

function altText(node) {
  const li = node?.['rdf:Alt']?.['rdf:li'];
  return typeof li === 'object' ? li['#text'] ?? '' : li ?? '';
}

/** Parses one look-profile XMP into what a sidecar's crs:Look needs. */
function parseLookProfile(xml) {
  const d = parser.parse(xml)?.['x:xmpmeta']?.['rdf:RDF']?.['rdf:Description'];
  if (!d || d['crs:PresetType'] !== 'Look') return null;
  const parameters = {};
  for (const [key, value] of Object.entries(d)) {
    if (/^crs:(Version|ProcessVersion|ConvertToGrayscale|CameraProfile|RGBTable|LookTable)$/.test(key)) {
      parameters[key.slice(4)] = value;
    }
  }
  return {
    name: altText(d['crs:Name']),
    uuid: d['crs:UUID'],
    group: altText(d['crs:Group']) || 'Profiles',
    copyright: d['crs:Copyright'] ?? '',
    supportsAmount: d['crs:SupportsAmount'] ?? 'False',
    supportsMonochrome: d['crs:SupportsMonochrome'] ?? 'False',
    supportsOutputReferred: d['crs:SupportsOutputReferred'] ?? 'False',
    cameraModelRestriction: d['crs:CameraModelRestriction'] ?? '',
    parameters,
  };
}

/** Finds the installed look profiles for a camera ("Fujifilm X-T5"), keyed by profile name. */
function loadLookProfiles(cameraName, dirs = LOOK_PROFILE_DIRS) {
  const found = new Map();
  for (const base of dirs) {
    const candidates = [path.join(base, cameraName), base];
    for (const dir of candidates) {
      if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) continue;
      for (const file of fs.readdirSync(dir)) {
        if (!file.startsWith(`${cameraName} `) || !file.endsWith('.xmp')) continue;
        const look = parseLookProfile(fs.readFileSync(path.join(dir, file), 'utf8'));
        if (look && look.cameraModelRestriction === cameraName && !found.has(look.name)) found.set(look.name, look);
      }
    }
  }
  return found;
}

/**
 * Resolves the Lightroom profile for a recipe.
 * Returns { cameraProfile, grayscale, look|null, profileName, warning|null }.
 */
function resolveProfile(recipe, lookProfiles) {
  // Sepia is a toned look profile, so it stays in colour mode.
  const grayscale = ['acros', 'monochrome'].includes(recipe.filmSim);

  if (recipe.filmSim in CAMERA_PROFILES) {
    const name = recipe.monoFilter
      ? `${FILTERED_PREFIX[recipe.filmSim]}+${recipe.monoFilter} Filter`
      : CAMERA_PROFILES[recipe.filmSim];
    return { cameraProfile: name, grayscale, look: null, profileName: name, warning: null };
  }

  const lookName = LOOK_PROFILES[recipe.filmSim];
  const look = lookName && lookProfiles.get(lookName);
  if (look) {
    return {
      cameraProfile: look.parameters.CameraProfile ?? FALLBACK_PROFILE,
      grayscale,
      look,
      profileName: look.name,
      warning: null,
    };
  }
  return {
    cameraProfile: FALLBACK_PROFILE,
    grayscale,
    look: null,
    profileName: FALLBACK_PROFILE,
    warning: `Lightroom has no "${lookName ?? recipe.filmSim}" profile for this camera, so Adobe Standard is used`,
  };
}

module.exports = { resolveProfile, loadLookProfiles, parseLookProfile, CAMERA_PROFILES, LOOK_PROFILES };
