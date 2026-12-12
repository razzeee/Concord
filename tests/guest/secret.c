#define _GNU_SOURCE
#include <fcntl.h>
#include <stdlib.h>
#include <sys/mman.h>
#include <unistd.h>

int main(int argc, char **argv) {
    char bytes[8193];
    size_t size = 0;
    while (size < sizeof bytes) {
        ssize_t n = read(STDIN_FILENO, bytes + size, sizeof bytes - size);
        if (n < 0) return 125;
        if (!n) break;
        size += n;
    }
    if (argc < 2 || !size || size == sizeof bytes) return 125;
    int fd = memfd_create("concord", MFD_ALLOW_SEALING);
    if (fd < 0 || write(fd, bytes, size) != (ssize_t)size ||
        fcntl(fd, F_ADD_SEALS, F_SEAL_SEAL | F_SEAL_WRITE | F_SEAL_GROW | F_SEAL_SHRINK) ||
        dup2(fd, 3) < 0 || setenv("CONCORD_SECRET_FILE", "/proc/self/fd/3", 1))
        return 125;
    if (fd != 3) close(fd);
    int sink = open("/dev/null", O_RDWR);
    for (int i = 0; i < 3; i++)
        if (dup2(sink, i) < 0) return 125;
    close(sink);
    execvp(argv[1], argv + 1);
    return 126;
}
