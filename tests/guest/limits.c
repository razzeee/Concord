#include <errno.h>
#include <fcntl.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

static int disk(void) {
    const long memory_budget = 512L * 1024 * 1024;
    const long workspace_capacity = 1024L * 1024 * 1024;
    if (open("/base/story", O_WRONLY) != -1 || errno != EROFS)
        return 1;
    int fd = open("fill", O_CREAT | O_EXCL | O_WRONLY, 0600);
    if (fd < 0)
        return 1;
    static char block[1024 * 1024];
    long total = 0;
    while (total < workspace_capacity) {
        ssize_t written = write(fd, block, sizeof block);
        if (written <= 0) {
            if (written != -1 || errno != ENOSPC || total <= memory_budget)
                return 1;
            printf("EROFS on base, ENOSPC after %ld bytes\n", total);
            return close(fd) || unlink("fill");
        }
        total += written;
    }
    return 1;
}

static int memory(void) {
    pid_t pid = fork();
    if (pid < 0)
        return 1;
    if (!pid) {
        size_t size = 600 * 1024 * 1024;
        volatile char *bytes = malloc(size);
        if (!bytes)
            _exit(1);
        for (size_t i = 0; i < size; i += 4096)
            bytes[i] = 1;
        _exit(1);
    }
    int status;
    return waitpid(pid, &status, 0) != pid || !WIFSIGNALED(status) ||
           WTERMSIG(status) != SIGKILL;
}

static int tasks(void) {
    const int task_budget = 128;
    int denied = 0;
    for (int i = 0; i <= task_budget; i++) {
        pid_t pid = fork();
        if (pid < 0) {
            denied = errno == EAGAIN;
            break;
        }
        if (!pid) {
            sleep(1);
            _exit(0);
        }
    }
    while (wait(NULL) > 0) {}
    return !denied;
}

static int cpu(void) {
    const int workers = 2;
    for (int i = 0; i < workers; i++) {
        pid_t pid = fork();
        if (pid < 0)
            return 1;
        if (!pid) {
            clock_t start = clock();
            while (clock() - start < CLOCKS_PER_SEC) {}
            _exit(0);
        }
    }
    for (int i = 0; i < workers; i++) {
        int status;
        if (wait(&status) < 0 || !WIFEXITED(status) || WEXITSTATUS(status))
            return 1;
    }
    return 0;
}

int main(int argc, char **argv) {
    if (argc != 2 || getuid() != 1000 ||
        access("/sys/fs/cgroup/concord/command/pids.max", R_OK) ||
        access("/dev/vport0p1", F_OK))
        return 1;
    if (!strcmp(argv[1], "disk"))
        return disk();
    if (!strcmp(argv[1], "memory"))
        return memory();
    if (!strcmp(argv[1], "tasks"))
        return tasks();
    if (!strcmp(argv[1], "cpu"))
        return cpu();
    return 1;
}
