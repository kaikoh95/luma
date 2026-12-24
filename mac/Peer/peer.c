// Says who is on the other end of the accepted unix socket on descriptor 3, as one JSON line:
// {"pid":n,"uid":n,"path":"...","chain":[{"pid":n,"path":"..."},...]}, or null.
#include <libproc.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/proc_info.h>
#include <sys/socket.h>
#include <sys/types.h>
#include <sys/un.h>
#include <unistd.h>

#define DEPTH 64 // ends a walk that would loop

static pid_t pids[DEPTH];
static char paths[DEPTH][PROC_PIDPATHINFO_MAXSIZE];

// The process and its parents up to PID 1. Gives their number, 0 if the process itself cannot be read.
static int chain(pid_t pid) {
    int depth = 0;
    while (depth < DEPTH) {
        // The short form, because the long one is refused for another user's process.
        struct proc_bsdshortinfo info;
        if (proc_pidinfo(pid, PROC_PIDT_SHORTBSDINFO, 0, &info, sizeof info) != (int)sizeof info) break;
        if (proc_pidpath(pid, paths[depth], sizeof paths[depth]) <= 0) {
            if (depth == 0) break;
            paths[depth][0] = 0;
        }
        pids[depth++] = pid;
        pid_t parent = (pid_t)info.pbsi_ppid;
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
        printf("%s{\"pid\":%d,\"path\":", i ? "," : "", pids[i]);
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
    pid_t pid = 0;
    socklen_t size = sizeof pid;
    uid_t uid;
    gid_t gid;
    if (getsockopt(3, SOL_LOCAL, LOCAL_PEERPID, &pid, &size) || pid <= 0 || getpeereid(3, &uid, &gid)) return none();
    int depth = chain(pid);
    if (!depth) return none();
    printf("{\"pid\":%d,\"uid\":%u,\"path\":", pid, uid);
    string(paths[0]);
    putchar(',');
    links(depth);
    puts("}");
    return 0;
}
#endif
