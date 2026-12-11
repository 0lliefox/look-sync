'use strict';
// Prints the starting Camera Raw settings for a look: its Adobe profile (and
// look profile, if any) with every adjustment neutral. Used by calibrate_looks.py.
// Usage: node base_settings.js '<recipe json>'

const path = require('node:path');
const { resolveProfile, loadLookProfiles } = require(path.join(__dirname, '../../src/lib/profiles'));

const recipe = JSON.parse(process.argv[2]);
const profile = resolveProfile({ monoFilter: null, ...recipe }, loadLookProfiles('Fujifilm X-T5'));
console.log(JSON.stringify({
  profileName: profile.profileName,
  crs: {
    Version: '17.2',
    ProcessVersion: '15.4',
    WhiteBalance: 'As Shot',
    CameraProfile: profile.cameraProfile,
    ConvertToGrayscale: profile.grayscale ? 'True' : 'False',
    Clarity2012: 0,
    GrainAmount: 0,
    HasSettings: 'True',
  },
  look: profile.look,
}));
