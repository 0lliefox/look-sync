'use strict';

// Sony tags as exiftool -G1:7 -n -a reports them (sony.READ_ARGS), from real DSC-RX100M7A files.

const base = {
  'Sony:ID-45088:CreativeStyle': 'Standard',
  'Sony:ID-74:CreativeStyle': 0,
  'Sony:ID-8196:Contrast': 0,
  'Sony:ID-8198:Sharpness': 0,
  'Sony:ID-8206:PictureEffect': 0,
  'Sony:ID-45097:ColorMode': 0,
  'IFD0:ID-271:Make': 'SONY',
  'IFD0:ID-272:Model': 'DSC-RX100M7A',
};

// DSC00062.JPG (2026-09-25): picture profile with the Cine1 gamma, saturation +17.
const CINE1 = {
  ...base,
  'Sony:ID-567:PictureProfile': 24,
  'Sony:ID-568:PictureProfile': 24,
  'Sony:ID-8197:Saturation': 17,
  'Sony:ID-45093:DynamicRangeOptimizer': 0,
  'ExifIFD:ID-34855:ISO': 6400,
};

// DSC00935.JPG (2026-10-28): iAuto picked the Portrait scene (0x0237 = 1, 0x0238 = 0).
const IAUTO_PORTRAIT = {
  ...base,
  'Sony:ID-567:PictureProfile': 1,
  'Sony:ID-568:PictureProfile': 0,
  'Sony:ID-8197:Saturation': 0,
  'Sony:ID-45093:DynamicRangeOptimizer': 3,
  'ExifIFD:ID-34855:ISO': 100,
};

// Neutral creative style: same gamma as Standard, told apart by the style and colour mode.
const NEUTRAL = {
  ...base,
  'Sony:ID-45088:CreativeStyle': 'Neutral',
  'Sony:ID-567:PictureProfile': 0,
  'Sony:ID-568:PictureProfile': 0,
  'Sony:ID-8197:Saturation': 0,
  'Sony:ID-45093:DynamicRangeOptimizer': 3,
  'Sony:ID-45097:ColorMode': 12,
};

// A picture profile on the still gamma: only its saturation (beyond ±3) gives it away.
const STILL_PROFILE = {
  ...base,
  'Sony:ID-567:PictureProfile': 0,
  'Sony:ID-568:PictureProfile': 0,
  'Sony:ID-8197:Saturation': 25,
  'Sony:ID-45093:DynamicRangeOptimizer': 0,
};

module.exports = { CINE1, IAUTO_PORTRAIT, NEUTRAL, STILL_PROFILE };
