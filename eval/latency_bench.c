#define _POSIX_C_SOURCE 200809L

#include "teclado_blood.h"

#include <errno.h>
#include <inttypes.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/utsname.h>
#include <time.h>

#define WARMUP_REQUESTS 2000u
#define TIMED_REQUESTS 20000u
#define OUT_CAP 65536u
#define DEFAULT_MAX_EDITS 1u

typedef enum {
    CALL_PREDICT,
    CALL_AUTOCORRECT,
    CALL_NEXT_WORDS,
    CALL_SUGGEST,
    CALL_SUGGEST_EX,
    CALL_SUGGEST_EX_CTX,
    CALL_PULSE_PREDICT_AUTOCORRECT,
    CALL_PULSE_SUGGEST,
} CallKind;

typedef struct {
    const char *label;
    CallKind kind;
    const char *first;
    const char *second;
    int32_t want_autocorrect;
    uint32_t max_edits;
    const char *prev2;
} BenchCase;

// max_edits=2 cases mirror the Android app policy for words of 6+ letters.
static const BenchCase CASES_ES[] = {
    {"predict h", CALL_PREDICT, "h", NULL, 0, 1, NULL},
    {"predict hol", CALL_PREDICT, "hol", NULL, 0, 1, NULL},
    {"predict xqz", CALL_PREDICT, "xqz", NULL, 0, 1, NULL},
    {"autocorrect perrro", CALL_AUTOCORRECT, "perrro", NULL, 0, 1, NULL},
    {"autocorrect perrro m2", CALL_AUTOCORRECT, "perrro", NULL, 0, 2, NULL},
    {"autocorrect hola", CALL_AUTOCORRECT, "hola", NULL, 0, 1, NULL},
    {"next_words son recomendaciones", CALL_NEXT_WORDS, "son", "recomendaciones", 0, 1, NULL},
    {"suggest want=0 hol", CALL_SUGGEST, "hol", NULL, 0, 1, NULL},
    {"suggest want=1 hol", CALL_SUGGEST, "hol", NULL, 1, 1, NULL},
    {"suggest want=0 perrro", CALL_SUGGEST, "perrro", NULL, 0, 1, NULL},
    {"suggest want=1 perrro", CALL_SUGGEST, "perrro", NULL, 1, 1, NULL},
    {"suggest want=1 perrro m2", CALL_SUGGEST, "perrro", NULL, 1, 2, NULL},
    {"suggest_ex vion", CALL_SUGGEST_EX, "vion", NULL, 1, 1, NULL},
    {"suggest_ex vion prev un", CALL_SUGGEST_EX, "vion", "un", 1, 1, NULL},
    {"suggest_ex holamundo", CALL_SUGGEST_EX, "holamundo", NULL, 1, 1, NULL},
    {"suggest_ex holamundo want=0", CALL_SUGGEST_EX, "holamundo", NULL, 0, 1, NULL},
    {"suggest_ex vamosalacasa", CALL_SUGGEST_EX, "vamosalacasa", NULL, 1, 1, NULL},
    {"suggest_ex porejemplo", CALL_SUGGEST_EX, "porejemplo", NULL, 1, 1, NULL},
    {"suggest_ex holanque", CALL_SUGGEST_EX, "holanque", NULL, 1, 1, NULL},
    {"suggest_ex_ctx holanque prev1 hola", CALL_SUGGEST_EX_CTX, "holanque", "hola", 1, 1, NULL},
    {"suggest_ex recomendaciones", CALL_SUGGEST_EX, "recomendaciones", NULL, 1, 1, NULL},
    {"suggest_ex_ctx q prev1 hola", CALL_SUGGEST_EX_CTX, "q", "hola", 1, 1, NULL},
    {"suggest_ex_ctx t prev1 que prev2 hola", CALL_SUGGEST_EX_CTX, "t", "que", 1, 1, "hola"},
    {"pulse predict+autocorrect hol", CALL_PULSE_PREDICT_AUTOCORRECT, "hol", NULL, 0, 1, NULL},
    {"pulse suggest want=1 hol", CALL_PULSE_SUGGEST, "hol", NULL, 1, 1, NULL},
    {"pulse predict+autocorrect perrro", CALL_PULSE_PREDICT_AUTOCORRECT, "perrro", NULL, 0, 1, NULL},
    {"pulse suggest want=1 perrro", CALL_PULSE_SUGGEST, "perrro", NULL, 1, 1, NULL},
    {"pulse suggest want=1 perrro m2", CALL_PULSE_SUGGEST, "perrro", NULL, 1, 2, NULL},
};

static const BenchCase CASES_EN[] = {
    {"predict h", CALL_PREDICT, "h", NULL, 0, 1, NULL},
    {"predict hel", CALL_PREDICT, "hel", NULL, 0, 1, NULL},
    {"predict xqz", CALL_PREDICT, "xqz", NULL, 0, 1, NULL},
    {"autocorrect helllo", CALL_AUTOCORRECT, "helllo", NULL, 0, 1, NULL},
    {"autocorrect helllo m2", CALL_AUTOCORRECT, "helllo", NULL, 0, 2, NULL},
    {"autocorrect hello", CALL_AUTOCORRECT, "hello", NULL, 0, 1, NULL},
    {"next_words thank you", CALL_NEXT_WORDS, "thank", "you", 0, 1, NULL},
    {"suggest want=0 hel", CALL_SUGGEST, "hel", NULL, 0, 1, NULL},
    {"suggest want=1 hel", CALL_SUGGEST, "hel", NULL, 1, 1, NULL},
    {"suggest want=0 helllo", CALL_SUGGEST, "helllo", NULL, 0, 1, NULL},
    {"suggest want=1 helllo", CALL_SUGGEST, "helllo", NULL, 1, 1, NULL},
    {"suggest want=1 helllo m2", CALL_SUGGEST, "helllo", NULL, 1, 2, NULL},
    {"pulse predict+autocorrect hel", CALL_PULSE_PREDICT_AUTOCORRECT, "hel", NULL, 0, 1, NULL},
    {"pulse suggest want=1 hel", CALL_PULSE_SUGGEST, "hel", NULL, 1, 1, NULL},
    {"pulse predict+autocorrect helllo", CALL_PULSE_PREDICT_AUTOCORRECT, "helllo", NULL, 0, 1, NULL},
    {"pulse suggest want=1 helllo", CALL_PULSE_SUGGEST, "helllo", NULL, 1, 1, NULL},
    {"pulse suggest want=1 helllo m2", CALL_PULSE_SUGGEST, "helllo", NULL, 1, 2, NULL},
};

static const BenchCase CASES_RU[] = {
    {"predict п", CALL_PREDICT, "п", NULL, 0, 1, NULL},
    {"predict прив", CALL_PREDICT, "прив", NULL, 0, 1, NULL},
    {"predict ъъъ", CALL_PREDICT, "ъъъ", NULL, 0, 1, NULL},
    {"autocorrect приветт", CALL_AUTOCORRECT, "приветт", NULL, 0, 1, NULL},
    {"autocorrect приветт m2", CALL_AUTOCORRECT, "приветт", NULL, 0, 2, NULL},
    {"autocorrect привет", CALL_AUTOCORRECT, "привет", NULL, 0, 1, NULL},
    {"next_words как дела", CALL_NEXT_WORDS, "как", "дела", 0, 1, NULL},
    {"suggest want=0 прив", CALL_SUGGEST, "прив", NULL, 0, 1, NULL},
    {"suggest want=1 прив", CALL_SUGGEST, "прив", NULL, 1, 1, NULL},
    {"suggest want=0 приветт", CALL_SUGGEST, "приветт", NULL, 0, 1, NULL},
    {"suggest want=1 приветт", CALL_SUGGEST, "приветт", NULL, 1, 1, NULL},
    {"suggest want=1 приветт m2", CALL_SUGGEST, "приветт", NULL, 1, 2, NULL},
    {"pulse predict+autocorrect прив", CALL_PULSE_PREDICT_AUTOCORRECT, "прив", NULL, 0, 1, NULL},
    {"pulse suggest want=1 прив", CALL_PULSE_SUGGEST, "прив", NULL, 1, 1, NULL},
    {"pulse predict+autocorrect приветт", CALL_PULSE_PREDICT_AUTOCORRECT, "приветт", NULL, 0, 1, NULL},
    {"pulse suggest want=1 приветт", CALL_PULSE_SUGGEST, "приветт", NULL, 1, 1, NULL},
    {"pulse suggest want=1 приветт m2", CALL_PULSE_SUGGEST, "приветт", NULL, 1, 2, NULL},
};

static const BenchCase *cases_for_pack(const char *pack_dir, size_t *count) {
    const size_t n = strlen(pack_dir);
    if (n >= 3u && strcmp(pack_dir + n - 3u, "/en") == 0) {
        *count = sizeof CASES_EN / sizeof CASES_EN[0];
        return CASES_EN;
    }
    if (n >= 3u && strcmp(pack_dir + n - 3u, "/ru") == 0) {
        *count = sizeof CASES_RU / sizeof CASES_RU[0];
        return CASES_RU;
    }
    *count = sizeof CASES_ES / sizeof CASES_ES[0];
    return CASES_ES;
}

static uint64_t now_ns(void) {
    struct timespec ts;
    if (clock_gettime(CLOCK_MONOTONIC, &ts) != 0) {
        fprintf(stderr, "clock_gettime(CLOCK_MONOTONIC): %s\n", strerror(errno));
        exit(1);
    }
    return (uint64_t)ts.tv_sec * 1000000000ull + (uint64_t)ts.tv_nsec;
}

static void read_cpu_model(char *out, size_t cap) {
    if (cap < 8u) {
        if (cap > 0u) out[0] = '\0';
        return;
    }
    memcpy(out, "unknown", 8u);
    FILE *f = fopen("/proc/cpuinfo", "r");
    if (f == NULL) return;
    char line[512];
    while (fgets(line, sizeof line, f) != NULL) {
        if (strncmp(line, "model name", 10u) != 0) continue;
        char *colon = strchr(line, ':');
        if (colon == NULL) break;
        char *p = colon + 1;
        while (*p == ' ' || *p == '\t') p++;
        char *end = p + strlen(p);
        while (end > p &&
               (end[-1] == '\n' || end[-1] == '\r' || end[-1] == ' ' || end[-1] == '\t')) {
            end--;
        }
        size_t len = (size_t)(end - p);
        if (len >= cap) len = cap - 1u;
        memcpy(out, p, len);
        out[len] = '\0';
        break;
    }
    fclose(f);
}

static int invoke_case(
    const BenchCase *c,
    uint64_t handle,
    uint8_t *out0,
    uint8_t *out1,
    size_t out_len,
    int64_t *len0,
    int64_t *len1
) {
    *len0 = 0;
    *len1 = 0;
    switch (c->kind) {
    case CALL_PREDICT: {
        int64_t rc = teclado_blood_predict(
            handle, (const uint8_t *)c->first, strlen(c->first), out0, out_len);
        if (rc < 0) {
            fprintf(stderr, "%s: predict returned %" PRId64 "\n", c->label, rc);
            return -1;
        }
        *len0 = rc;
        return 0;
    }
    case CALL_AUTOCORRECT: {
        int64_t rc = teclado_blood_autocorrect(
            handle, (const uint8_t *)c->first, strlen(c->first), c->max_edits, out0, out_len);
        if (rc < 0) {
            fprintf(stderr, "%s: autocorrect returned %" PRId64 "\n", c->label, rc);
            return -1;
        }
        *len0 = rc;
        return 0;
    }
    case CALL_NEXT_WORDS: {
        int64_t rc = teclado_blood_next_words(
            handle,
            (const uint8_t *)c->first,
            strlen(c->first),
            (const uint8_t *)c->second,
            strlen(c->second),
            out0,
            out_len);
        if (rc < 0) {
            fprintf(stderr, "%s: next_words returned %" PRId64 "\n", c->label, rc);
            return -1;
        }
        *len0 = rc;
        return 0;
    }
    case CALL_SUGGEST:
    case CALL_PULSE_SUGGEST: {
        int64_t rc = teclado_blood_suggest(
            handle,
            (const uint8_t *)c->first,
            strlen(c->first),
            c->max_edits,
            c->want_autocorrect,
            out0,
            out_len);
        if (rc < 0) {
            fprintf(stderr, "%s: suggest returned %" PRId64 "\n", c->label, rc);
            return -1;
        }
        *len0 = rc;
        return 0;
    }
    case CALL_SUGGEST_EX: {
        const uint8_t *prev = NULL;
        size_t prev_len = 0u;
        if (c->second != NULL) {
            prev = (const uint8_t *)c->second;
            prev_len = strlen(c->second);
        }
        int64_t rc = teclado_blood_suggest_ex(
            handle,
            (const uint8_t *)c->first,
            strlen(c->first),
            prev,
            prev_len,
            c->max_edits,
            c->want_autocorrect,
            out0,
            out_len);
        if (rc < 0) {
            fprintf(stderr, "%s: suggest_ex returned %" PRId64 "\n", c->label, rc);
            return -1;
        }
        *len0 = rc;
        return 0;
    }
    case CALL_SUGGEST_EX_CTX: {
        const uint8_t *prev1 = NULL;
        size_t prev1_len = 0u;
        if (c->second != NULL) {
            prev1 = (const uint8_t *)c->second;
            prev1_len = strlen(c->second);
        }
        const uint8_t *prev2 = NULL;
        size_t prev2_len = 0u;
        if (c->prev2 != NULL) {
            prev2 = (const uint8_t *)c->prev2;
            prev2_len = strlen(c->prev2);
        }
        int64_t rc = teclado_blood_suggest_ex_ctx(
            handle,
            (const uint8_t *)c->first,
            strlen(c->first),
            prev1,
            prev1_len,
            prev2,
            prev2_len,
            c->max_edits,
            c->want_autocorrect,
            out0,
            out_len);
        if (rc < 0) {
            fprintf(stderr, "%s: suggest_ex_ctx returned %" PRId64 "\n", c->label, rc);
            return -1;
        }
        *len0 = rc;
        return 0;
    }
    case CALL_PULSE_PREDICT_AUTOCORRECT: {
        int64_t p = teclado_blood_predict(
            handle, (const uint8_t *)c->first, strlen(c->first), out0, out_len);
        if (p < 0) {
            fprintf(stderr, "%s: predict returned %" PRId64 "\n", c->label, p);
            return -1;
        }
        int64_t a = teclado_blood_autocorrect(
            handle, (const uint8_t *)c->first, strlen(c->first), c->max_edits, out1, out_len);
        if (a < 0) {
            fprintf(stderr, "%s: autocorrect returned %" PRId64 "\n", c->label, a);
            return -1;
        }
        *len0 = p;
        *len1 = a;
        return 0;
    }
    }
    return -1;
}

static uint64_t checksum_add(uint64_t sum, const uint8_t *buf, size_t len) {
    for (size_t i = 0u; i < len; i++) {
        sum += (uint64_t)buf[i];
    }
    return sum;
}

static int cmp_u64(const void *a, const void *b) {
    uint64_t va = *(const uint64_t *)a;
    uint64_t vb = *(const uint64_t *)b;
    return (va > vb) - (va < vb);
}

static uint64_t percentile_nearest_rank(const uint64_t *sorted, size_t n, size_t p) {
    size_t rank = (n * p + 99u) / 100u;
    if (rank == 0u) rank = 1u;
    if (rank > n) rank = n;
    return sorted[rank - 1u];
}

static int bench_case(
    const BenchCase *c,
    uint64_t handle,
    uint8_t *out0,
    uint8_t *out1,
    uint64_t *samples,
    uint64_t *checksum
) {
    int64_t len0 = 0;
    int64_t len1 = 0;
    for (size_t i = 0u; i < (size_t)WARMUP_REQUESTS; i++) {
        if (invoke_case(c, handle, out0, out1, OUT_CAP, &len0, &len1) != 0) {
            fprintf(stderr, "%s: warmup failed at %zu\n", c->label, i);
            return -1;
        }
    }
    uint64_t sum = 0u;
    for (size_t i = 0u; i < (size_t)TIMED_REQUESTS; i++) {
        uint64_t start = now_ns();
        if (invoke_case(c, handle, out0, out1, OUT_CAP, &len0, &len1) != 0) {
            fprintf(stderr, "%s: timed request failed at %zu\n", c->label, i);
            return -1;
        }
        uint64_t end = now_ns();
        samples[i] = end - start;
        sum = checksum_add(sum, out0, (size_t)len0);
        sum = checksum_add(sum, out1, (size_t)len1);
    }
    *checksum = sum;
    return 0;
}

int main(int argc, char **argv) {
    if (argc != 4) {
        fprintf(stderr, "usage: %s PACK_DIR LIB_SHA256 BLOOD_VERSION\n", argv[0]);
        return 2;
    }
    const char *pack_dir = argv[1];
    const char *lib_sha256 = argv[2];
    const char *blood_version = argv[3];

    struct utsname uts;
    if (uname(&uts) != 0) {
        fprintf(stderr, "uname: %s\n", strerror(errno));
        return 1;
    }
    char cpu[256];
    read_cpu_model(cpu, sizeof cpu);

    uint8_t *out0 = malloc((size_t)OUT_CAP);
    uint8_t *out1 = malloc((size_t)OUT_CAP);
    uint64_t *samples = malloc((size_t)TIMED_REQUESTS * sizeof(uint64_t));
    if (out0 == NULL || out1 == NULL || samples == NULL) {
        fprintf(stderr, "out of memory\n");
        free(out0);
        free(out1);
        free(samples);
        return 1;
    }

    uint64_t handle = 0u;
    int64_t init_rc = teclado_blood_init(
        (const uint8_t *)pack_dir, strlen(pack_dir), &handle);
    if (init_rc != 0 || handle == 0u) {
        fprintf(stderr, "init(%s) returned %" PRId64 "\n", pack_dir, init_rc);
        free(out0);
        free(out1);
        free(samples);
        return 1;
    }

    size_t case_count = 0u;
    const BenchCase *cases = cases_for_pack(pack_dir, &case_count);
    uint64_t bad_handle = UINT64_C(0xDEADBEEFCAFE0001);
    const char *bad_dir = "/definitely/not/a/teclado_pack";
    int64_t bad_init = teclado_blood_init(
        (const uint8_t *)bad_dir, strlen(bad_dir), &bad_handle);
    int64_t null_out = teclado_blood_init(
        (const uint8_t *)pack_dir, strlen(pack_dir), NULL);
    int64_t bad_handle_predict = teclado_blood_predict(
        0u, (const uint8_t *)"hol", 3u, out0, OUT_CAP);
    int64_t bad_handle_suggest = teclado_blood_suggest(
        0u, (const uint8_t *)"hol", 3u, DEFAULT_MAX_EDITS, 1, out0, OUT_CAP);
    int64_t bad_handle_suggest_ex = teclado_blood_suggest_ex(
        0u, (const uint8_t *)"vion", 4u, NULL, 0u, DEFAULT_MAX_EDITS, 1, out0, OUT_CAP);
    int64_t bad_handle_suggest_ex_ctx = teclado_blood_suggest_ex_ctx(
        0u, (const uint8_t *)"q", 1u, NULL, 0u, NULL, 0u, DEFAULT_MAX_EDITS, 1, out0, OUT_CAP);
    uint8_t tiny[2] = {0u, 0u};
    int64_t small_suggest = teclado_blood_suggest(
        handle, (const uint8_t *)cases[0].first, strlen(cases[0].first),
        cases[0].max_edits, 1, tiny, sizeof tiny);
    int64_t small_suggest_ex = teclado_blood_suggest_ex(
        handle, (const uint8_t *)cases[0].first, strlen(cases[0].first),
        NULL, 0u, cases[0].max_edits, 1, tiny, sizeof tiny);
    int64_t small_suggest_ex_ctx = teclado_blood_suggest_ex_ctx(
        handle, (const uint8_t *)cases[0].first, strlen(cases[0].first),
        NULL, 0u, NULL, 0u, cases[0].max_edits, 1, tiny, sizeof tiny);
    const uint8_t bad_utf8[1] = {0xFFu};
    int64_t bad_utf8_suggest = teclado_blood_suggest(
        handle, bad_utf8, 1u, DEFAULT_MAX_EDITS, 1, out0, OUT_CAP);
    int64_t bad_utf8_suggest_ex = teclado_blood_suggest_ex(
        handle, bad_utf8, 1u, NULL, 0u, DEFAULT_MAX_EDITS, 1, out0, OUT_CAP);
    int64_t bad_utf8_suggest_ex_ctx = teclado_blood_suggest_ex_ctx(
        handle, bad_utf8, 1u, NULL, 0u, NULL, 0u, DEFAULT_MAX_EDITS, 1, out0, OUT_CAP);

    if (bad_init != -1 ||
        bad_handle != UINT64_C(0xDEADBEEFCAFE0001) ||
        null_out != -1 ||
        bad_handle_predict != -1 ||
        bad_handle_suggest != -1 ||
        bad_handle_suggest_ex != -1 ||
        bad_handle_suggest_ex_ctx != -1 ||
        small_suggest != -2 ||
        small_suggest_ex != -2 ||
        small_suggest_ex_ctx != -2 ||
        tiny[0] != 0u ||
        tiny[1] != 0u ||
        bad_utf8_suggest != -1 ||
        bad_utf8_suggest_ex != -1 ||
        bad_utf8_suggest_ex_ctx != -1) {
        fprintf(
            stderr,
            "invalid argument checks failed: pack=%" PRId64 " handle=%" PRId64
            " null_out=%" PRId64 " predict0=%" PRId64 " suggest0=%" PRId64
            " suggest_ex0=%" PRId64 " suggest_ex_ctx0=%" PRId64 " small=%" PRId64
            " small_ex=%" PRId64 " small_ctx=%" PRId64 " utf8=%" PRId64
            " utf8_ex=%" PRId64 " utf8_ctx=%" PRId64 " tiny=%u,%u\n",
            bad_init,
            bad_handle,
            null_out,
            bad_handle_predict,
            bad_handle_suggest,
            bad_handle_suggest_ex,
            bad_handle_suggest_ex_ctx,
            small_suggest,
            small_suggest_ex,
            small_suggest_ex_ctx,
            bad_utf8_suggest,
            bad_utf8_suggest_ex,
            bad_utf8_suggest_ex_ctx,
            (unsigned)tiny[0],
            (unsigned)tiny[1]);
        teclado_blood_close(handle);
        free(out0);
        free(out1);
        free(samples);
        return 1;
    }

    printf("teclado_blood latency bench (host x86_64, not Android device)\n");
    printf("uname: %s %s %s\n", uts.sysname, uts.release, uts.machine);
    printf("cpu: %s\n", cpu);
    printf("blood: %s\n", blood_version);
    printf("lib_sha256: %s\n", lib_sha256);
    printf("pack: %s\n", pack_dir);
    printf(
        "clock: CLOCK_MONOTONIC; warmup=%u; N=%u; default_max_edits=%u; out_cap=%u\n",
        WARMUP_REQUESTS,
        TIMED_REQUESTS,
        DEFAULT_MAX_EDITS,
        OUT_CAP);
    printf("checks: invalid-pack=-1 invalid-handle=-1 null-out-handle=-1 small-buffer=-2 invalid-utf8=-1 (suggest, suggest_ex and suggest_ex_ctx) ok\n");
    printf(
        "%-36s %10s %10s %10s %10s %10s %20s\n",
        "case",
        "min_us",
        "p50_us",
        "p95_us",
        "p99_us",
        "max_us",
        "checksum");

    for (size_t i = 0u; i < case_count; i++) {
        uint64_t checksum = 0u;
        if (bench_case(&cases[i], handle, out0, out1, samples, &checksum) != 0) {
            teclado_blood_close(handle);
            free(out0);
            free(out1);
            free(samples);
            return 1;
        }
        qsort(samples, (size_t)TIMED_REQUESTS, sizeof(uint64_t), cmp_u64);
        printf(
            "%-36s %10.3f %10.3f %10.3f %10.3f %10.3f %20" PRIu64 "\n",
            cases[i].label,
            (double)samples[0] / 1000.0,
            (double)percentile_nearest_rank(samples, (size_t)TIMED_REQUESTS, 50u) / 1000.0,
            (double)percentile_nearest_rank(samples, (size_t)TIMED_REQUESTS, 95u) / 1000.0,
            (double)percentile_nearest_rank(samples, (size_t)TIMED_REQUESTS, 99u) / 1000.0,
            (double)samples[(size_t)TIMED_REQUESTS - 1u] / 1000.0,
            checksum);
    }

    teclado_blood_close(handle);
    free(out0);
    free(out1);
    free(samples);
    return 0;
}
