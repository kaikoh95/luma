// Says who is on the other end of the accepted unix socket on descriptor 3, as one JSON line:
// {"pid":n,"uid":n,"path":"...","chain":[{"pid":n,"path":"..."},...]}, or null. The answer of mac/Peer/peer.c.
#define _GNU_SOURCE
#include <limits.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/types.h>
#include <sys/un.h>
#include <unistd.h>

#define DEPTH 64 // ends a walk that would loop

static pid_t pids[DEPTH];
static char paths[DEPTH][PATH_MAX];

// The parent of a process and the time it began, from /proc/<pid>/stat. 0 if it cannot be read.
static int stat_of(pid_t pid, pid_t *parent, unsigned long long *began) {
    char name[64], text[4096];
    snprintf(name, sizeof name, "/proc/%d/stat", (int)pid);
    FILE *file = fopen(name, "r");
    if (!file) return 0;
    size_t length = fread(text, 1, sizeof text - 1, file);
    fclose(file);
    text[length] = 0;
    // The name of the program stands in brackets and may hold brackets and spaces: what counts begins after the last.
    char *at = strrchr(text, ')');
    int found = 0;
    if (!at || sscanf(at + 1, " %*c %d", &found) != 1) return 0;
    *parent = (pid_t)found;
    // The time it began is field 22 of the line, the 20th after the name.
    at++;
    for (int field = 0; field < 19; field++) {
        at += strspn(at, " ");
        at += strcspn(at, " ");
    }
    return sscanf(at, " %llu", began) == 1;
}

// The process and its parents up to PID 1. Gives their number, 0 if the process itself cannot be read.
static int chain(pid_t pid) {
    int depth = 0;
    while (depth < DEPTH) {
        pid_t parent, same;
        unsigned long long began, again;
        if (!stat_of(pid, &parent, &began)) break;
        char name[64];
        snprintf(name, sizeof name, "/proc/%d/exe", (int)pid);
        // Another user's process does not show its file.
        ssize_t length = readlink(name, paths[depth], sizeof paths[depth] - 1);
        if (length <= 0) {
            if (depth == 0) break;
            length = 0;
        }
        paths[depth][length] = 0;
        // Read twice: a number that was given to a new process in between is no link of this chain.
        if (!stat_of(pid, &same, &again) || again != began || same != parent) break;
        pids[depth++] = pid;
        if (pid == 1 || parent <= 0 || parent == pid) break;
        pid = parent;
    }
    return depth;
}

static void string(const char *text) {
    putchar('"');
    for (const unsigned char *at = (const unsigned char *)text; *at; at++) {
        if (*at == '"' || *at == '\\') printf("\\%c", *at);
        else if (*at < 0x20) printf("\\u%04x", *at);
        else putchar(*at);
    }
    putchar('"');
}

static void links(int depth) {
    printf("\"chain\":[");
    for (int i = 0; i < depth; i++) {
        printf("%s{\"pid\":%d,\"path\":", i ? "," : "", (int)pids[i]);
        string(paths[i]);
        putchar('}');
    }
    putchar(']');
}

static int none(void) {
    puts("null");
    return 1;
}

#ifdef PEER_CHAIN_TEST
int main(int argc, char **argv) {
    int depth = argc == 2 ? chain((pid_t)atoi(argv[1])) : 0;
    if (!depth) return none();
    putchar('{');
    links(depth);
    puts("}");
    return 0;
}
#else
int main(void) {
    struct sockaddr_un address;
    socklen_t length = sizeof address;
    if (getsockname(3, (struct sockaddr *)&address, &length) || address.sun_family != AF_UNIX) return none();
    struct ucred peer;
    socklen_t size = sizeof peer;
    if (getsockopt(3, SOL_SOCKET, SO_PEERCRED, &peer, &size) || size != sizeof peer || peer.pid <= 0) return none();
    int depth = chain(peer.pid);
    if (!depth) return none();
    printf("{\"pid\":%d,\"uid\":%u,\"path\":", (int)peer.pid, (unsigned)peer.uid);
    string(paths[0]);
    putchar(',');
    links(depth);
    puts("}");
    return 0;
}
#endif
