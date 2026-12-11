// Drives RAW conversion on a USB-connected Fujifilm camera through the XRFC
// library that ships inside FUJIFILM X RAW STUDIO (loaded from the installed
// app, never copied). Function signatures were recovered from X RAW STUDIO's
// own calls into the library; see README "Camera calibration".
//
// Usage (run from inside the XRFCHarness.app bundle built by build.sh):
//   xrfc-harness battery
//       print the camera battery state and charge
//   xrfc-harness caps
//       connect and print every setting's current value and allowed values
//   xrfc-harness convert <raf> <outDir> [Name=value ...]
//       send one RAF, apply its as-shot settings, override the given settings,
//       and convert once per "--" separated group:
//       convert a.RAF out HighlightTone=-20 -- HighlightTone=0 -- HighlightTone=20
//
// Output: one line per conversion, "OK <outfile>" or "ERR <code> <what>".

#import <Foundation/Foundation.h>
#include <dlfcn.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

#define XRFC_PATH "/Applications/FUJIFILM X RAW STUDIO.app/Contents/Frameworks/XRFC.dylib"

typedef struct {
    char path1[0x800];        // X RAW STUDIO passes a Desktop-based working path
    char appSupport[0x800];   // and its Application Support folder (recipes)
    char softwareName[0x100];
} XRFC_LibrarySettings;

typedef long (*fn_init)(XRFC_LibrarySettings *);
typedef long (*fn_void)(void);
typedef long (*fn_str)(const char *);
typedef long (*fn_convert)(const char *, char *);
typedef long (*fn_cap)(long *, long *);
typedef long (*fn_set)(long);
typedef long (*fn_get)(long *);

static void *lib;

static void *sym(const char *name) {
    void *p = dlsym(lib, name);
    if (!p) {
        fprintf(stderr, "missing symbol %s\n", name);
        exit(2);
    }
    return p;
}

// Settings with simple long-valued Cap/Set/Get calls.
static const char *SETTINGS[] = {
    "FilmSimulation", "DynamicRange", "WideDRange", "HighlightTone", "ShadowTone", "Color",
    "Sharpness", "NoiseReduction", "Clarity", "GrainEffect", "GrainEffectSize", "ChromeEffect",
    "ColorChromeBlue", "SmoothSkinEffect", "WhiteBalance", "ExposureBias", "BlackImageTone",
    "FileType", "ImageSize", "ImageQuality", "ColorSpace", "LensModulation", "Rotation", NULL,
};

static int known(const char *name) {
    for (int i = 0; SETTINGS[i]; i++)
        if (!strcmp(SETTINGS[i], name)) return 1;
    return 0;
}

static long call_set(const char *name, long value) {
    char s[128];
    snprintf(s, sizeof s, "XRFC_Set%s", name);
    return ((fn_set)sym(s))(value);
}

static void print_caps(void) {
    for (int i = 0; SETTINGS[i]; i++) {
        char cap[128], get[128];
        snprintf(cap, sizeof cap, "XRFC_Cap%s", SETTINGS[i]);
        snprintf(get, sizeof get, "XRFC_Get%s", SETTINGS[i]);
        long cur = 0, count = 0;
        long rg = ((fn_get)sym(get))(&cur);
        long rc = ((fn_cap)sym(cap))(&count, NULL);
        printf("%s current=%ld (rc %ld) allowed[%ld] (rc %ld):", SETTINGS[i], cur, rg, count, rc);
        if (rc == 0 && count > 0 && count < 4096) {
            long *list = calloc((size_t)count, sizeof(long));
            if (((fn_cap)sym(cap))(&count, list) == 0)
                for (long k = 0; k < count; k++) printf(" %ld", list[k]);
            free(list);
        }
        printf("\n");
    }
}

static int run(int argc, char **argv) {
    lib = dlopen(XRFC_PATH, RTLD_NOW | RTLD_LOCAL);
    if (!lib) {
        fprintf(stderr, "dlopen failed: %s\n", dlerror());
        return 2;
    }
    XRFC_LibrarySettings settings;
    memset(&settings, 0, sizeof settings);
    const char *home = getenv("HOME");
    const char *work = getenv("XRFC_WORK_DIR");
    snprintf(settings.path1, sizeof settings.path1, "%s", work ? work : "/tmp");
    snprintf(settings.appSupport, sizeof settings.appSupport, "%s/Library/Application Support/com.fujifilm.denji/X RAW STUDIO", home);
    snprintf(settings.softwareName, sizeof settings.softwareName, "X RAW STUDIO");

    long rc = ((fn_init)sym("XRFC_Init"))(&settings);
    printf("INIT %ld\n", rc);
    if (rc != 0 && rc != 0x1001) return 1;
    // The camera is discovered asynchronously through ImageCaptureCore on the
    // main run loop, so the first attempts can fail while it is announced.
    for (int attempt = 0; attempt < 20; attempt++) {
        rc = ((fn_void)sym("XRFC_OpenUSB"))();
        if (rc == 0) break;
        usleep(500 * 1000);
    }
    printf("OPENUSB %ld\n", rc);
    if (rc != 0) {
        ((fn_void)sym("XRFC_Exit"))();
        return 1;
    }

    int status = 0;
    if (!strcmp(argv[1], "slots")) {
        // Read-only: the camera's C1-C7 custom settings. XRFC_EnumCustomSettings
        // returns 214-byte records starting with a 30-byte name; XRFC_LoadCustomSettings
        // copies one slot into the library's local settings (nothing is written to the camera).
        if (argc >= 3) printf("SEND %ld\n", ((fn_str)sym("XRFC_SendImage"))(argv[2]));
        long count = 0;
        static unsigned char records[16 * 214];
        typedef long (*fn_enum)(long *, void *);
        typedef long (*fn_load)(long, void *);
        rc = ((fn_enum)sym("XRFC_EnumCustomSettings"))(&count, records);
        printf("SLOTS rc=%ld count=%ld\n", rc, count);
        static unsigned char rejected[65536];
        const char *show[] = {"FilmSimulation", "DynamicRange", "HighlightTone", "ShadowTone", "Color", "Sharpness",
                              "NoiseReduction", "Clarity", "GrainEffect", "GrainEffectSize", "ChromeEffect", "ColorChromeBlue",
                              "WhiteBalance", "BlackImageTone", NULL};
        for (long s = 0; s < count && s < 16; s++) {
            char name[31] = {0};
            memcpy(name, records + s * 214, 30);
            memset(rejected, 0, sizeof rejected);
            long lrc = ((fn_load)sym("XRFC_LoadCustomSettings"))(s + 1, rejected);
            printf("C%ld name=\"%s\" load=%ld", s + 1, name, lrc);
            for (int k = 0; show[k]; k++) {
                char get[128];
                long v = 0;
                snprintf(get, sizeof get, "XRFC_Get%s", show[k]);
                long grc = ((fn_get)sym(get))(&v);
                if (grc == 0) printf(" %s=%ld", show[k], v);
            }
            printf("\n");
        }
    } else if (!strcmp(argv[1], "battery")) {
        // XRFC_CheckBatteryInfo(body, grip, grip2, bodyRatio, gripRatio, grip2Ratio, body2, body2Ratio)
        long v[8] = {0};
        typedef long (*fn_batt)(long *, long *, long *, long *, long *, long *, long *, long *);
        rc = ((fn_batt)sym("XRFC_CheckBatteryInfo"))(&v[0], &v[1], &v[2], &v[3], &v[4], &v[5], &v[6], &v[7]);
        printf("BATTERY rc=%ld body_state=%ld body_percent=%ld grip_state=%ld grip_percent=%ld grip2_state=%ld grip2_percent=%ld body2_state=%ld body2_percent=%ld\n",
               rc, v[0], v[3], v[1], v[4], v[2], v[5], v[6], v[7]);
    } else if (!strcmp(argv[1], "caps")) {
        // settings belong to an image, so load one first when given
        if (argc >= 3) {
            printf("SEND %ld\n", ((fn_str)sym("XRFC_SendImage"))(argv[2]));
            printf("REFLECT %ld\n", ((fn_void)sym("XRFC_ReflectShootingCond"))());
        }
        print_caps();
    } else if (!strcmp(argv[1], "convert") && argc >= 4) {
        rc = ((fn_str)sym("XRFC_SendImage"))(argv[2]);
        printf("SEND %ld\n", rc);
        if (rc != 0) status = 1;
        int i = 4;
        while (!status) {
            // XRFC_ReflectShootingCond would lock the conversion to the as-shot
            // settings ("Shooting Condition" mode), so it is only used on request.
            if (getenv("XRFC_REFLECT")) printf("REFLECT %ld\n", ((fn_void)sym("XRFC_ReflectShootingCond"))());
            for (; i < argc && strcmp(argv[i], "--"); i++) {
                char name[64];
                long value;
                if (sscanf(argv[i], "%63[^=]=%ld", name, &value) != 2 || !known(name)) {
                    printf("ERR 0 bad setting %s\n", argv[i]);
                    continue;
                }
                rc = call_set(name, value);
                char get[128];
                long now = 0;
                snprintf(get, sizeof get, "XRFC_Get%s", name);
                ((fn_get)sym(get))(&now);
                if (rc != 0) printf("ERR %ld set %s=%ld\n", rc, name, value);
                else if (now != value) printf("WARN %s reads back %ld after set %ld\n", name, now, value);
            }
            char outName[1024] = {0};
            rc = ((fn_convert)sym("XRFC_ConvertImage"))(argv[3], outName);
            if (rc == 0) printf("OK %s/%s\n", argv[3], outName);
            else printf("ERR %ld convert\n", rc);
            fflush(stdout);
            if (i >= argc) break;
            i++;  // skip "--"
        }
    } else {
        fprintf(stderr, "unknown command\n");
        status = 2;
    }
    ((fn_void)sym("XRFC_Close"))();
    ((fn_void)sym("XRFC_Exit"))();
    return status;
}

int main(int argc, char **argv) {
    if (argc < 2) {
        fprintf(stderr, "usage: xrfc-harness caps | convert <raf> <outDir> [Name=value ...] [-- ...]\n");
        return 2;
    }
    @autoreleasepool {
        // XRFC blocks while ImageCaptureCore delivers events on the main run loop,
        // so the work runs on a background thread and exits the process when done.
        dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
            int status = run(argc, argv);
            fflush(stdout);
            exit(status);
        });
        CFRunLoopRun();
    }
    return 0;
}
