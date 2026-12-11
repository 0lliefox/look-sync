'use strict';

// Numeric Fujifilm tags as exiftool -G1 -n reports them, taken from real X-T5 files.

// DSCF6967.JPG (2026-02-14), shot with the PRO NEG 160C recipe.
const PRO_NEG_160C = {
  'IFD0:Make': 'FUJIFILM',
  'IFD0:Model': 'X-T5',
  'FujiFilm:Sharpness': 130,
  'FujiFilm:WhiteBalance': 0,
  'FujiFilm:Saturation': 224,
  'FujiFilm:WhiteBalanceFineTune': '20 -60',
  'FujiFilm:NoiseReduction': 736,
  'FujiFilm:Clarity': -1000,
  'FujiFilm:ShadowTone': 24,
  'FujiFilm:HighlightTone': 24,
  'FujiFilm:GrainEffectRoughness': 32,
  'FujiFilm:ColorChromeEffect': 64,
  'FujiFilm:GrainEffectSize': 16,
  'FujiFilm:ColorChromeFXBlue': 32,
  'FujiFilm:FilmMode': 2560,
  'FujiFilm:DevelopmentDynamicRange': 200,
};

// The most common look on the SD card: PORTRA 800 with highlights -1 and clarity 0.
const PORTRA_VARIANT = {
  'IFD0:Make': 'FUJIFILM',
  'IFD0:Model': 'X-T5',
  'FujiFilm:Sharpness': 2,
  'FujiFilm:WhiteBalance': 0xff0,
  'FujiFilm:ColorTemperature': 6600,
  'FujiFilm:Saturation': 0xc0,
  'FujiFilm:WhiteBalanceFineTune': '-20 -60',
  'FujiFilm:NoiseReduction': 736,
  'FujiFilm:Clarity': 0,
  'FujiFilm:ShadowTone': 8,
  'FujiFilm:HighlightTone': 16,
  'FujiFilm:GrainEffectRoughness': 64,
  'FujiFilm:ColorChromeEffect': 64,
  'FujiFilm:GrainEffectSize': 32,
  'FujiFilm:ColorChromeFXBlue': 0,
  'FujiFilm:FilmMode': 0x600,
  'FujiFilm:DevelopmentDynamicRange': 400,
};

// The unsaved Classic Chrome recipe from the SD card.
const CLASSIC_CHROME_CUSTOM = {
  ...PORTRA_VARIANT,
  'FujiFilm:HighlightTone': 24,
  'FujiFilm:ShadowTone': -8,
  'FujiFilm:GrainEffectRoughness': 0,
  'FujiFilm:GrainEffectSize': 0,
  'FujiFilm:ColorChromeEffect': 32,
};

// Acros with a red filter and warm toning (KODAK T-MAX P3200 style).
const ACROS_RED = {
  'IFD0:Make': 'FUJIFILM',
  'IFD0:Model': 'X-T5',
  'FujiFilm:Sharpness': 4,
  'FujiFilm:WhiteBalance': 0xff0,
  'FujiFilm:Saturation': 0x501,
  'FujiFilm:NoiseReduction': 736,
  'FujiFilm:Clarity': 1000,
  'FujiFilm:ShadowTone': -48,
  'FujiFilm:HighlightTone': -16,
  'FujiFilm:GrainEffectRoughness': 64,
  'FujiFilm:GrainEffectSize': 32,
  'FujiFilm:ColorChromeEffect': 0,
  'FujiFilm:ColorChromeFXBlue': 0,
  'FujiFilm:BWAdjustment': -1,
  'FujiFilm:BWMagentaGreen': -1,
  'FujiFilm:DevelopmentDynamicRange': 400,
};

module.exports = { PRO_NEG_160C, PORTRA_VARIANT, CLASSIC_CHROME_CUSTOM, ACROS_RED };
