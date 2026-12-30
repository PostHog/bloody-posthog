// Declares what it uses itself: a cross build has no headers for its target's libc.
typedef __SIZE_TYPE__ size;

extern int isatty(int fd);
extern int posix_openpt(int flags);
extern int grantpt(int fd);
extern int unlockpt(int fd);
extern char *ptsname(int fd);
extern int open(const char *path, int flags, ...);
extern int close(int fd);
extern int fcntl(int fd, int command, ...);
extern int ioctl(int fd, unsigned long request, ...);
extern long read(int fd, void *into, size count);
extern int tcgetattr(int fd, void *out);
extern int tcsetattr(int fd, int when, const void *settings);

typedef struct { int fd; short events, revents; } poll_entry;
#ifdef __APPLE__
extern int poll(poll_entry *entries, unsigned int count, int timeout_ms);
typedef unsigned long terminal_flags;
enum { NO_CONTROLLING_TERMINAL = 0x20000 };
#define GET_SIZE 0x40087468UL
#define SET_SIZE 0x80087467UL
#else
extern int poll(poll_entry *entries, unsigned long count, int timeout_ms);
typedef unsigned int terminal_flags;
enum { NO_CONTROLLING_TERMINAL = 0x100 };
#define GET_SIZE 0x5413UL
#define SET_SIZE 0x5414UL
#endif
enum { READ_WRITE = 2, SET_DESCRIPTOR_FLAGS = 2, CLOSE_ON_EXEC = 1, READABLE = 1, HUNG_UP = 0x10, POST_PROCESS = 1 };

// A struct termios starts with the input and the output flags, and has at most 72 bytes.
typedef union { terminal_flags flags[2]; char bytes[256]; } settings;

static void copy_size(int to) {
    unsigned short cells[4];
    if (ioctl(2, GET_SIZE, cells) == 0) ioctl(to, SET_SIZE, cells);
}

static int prepare(int reader, char *path, size capacity) {
    fcntl(reader, SET_DESCRIPTOR_FLAGS, CLOSE_ON_EXEC);
    if (grantpt(reader) != 0 || unlockpt(reader) != 0) return -1;
    const char *name = ptsname(reader);
    if (!name) return -1;
    size length = 0;
    while (name[length]) length++;
    if (length >= capacity) return -1;
    for (size i = 0; i <= length; i++) path[i] = name[i];
    int writer = open(path, READ_WRITE | NO_CONTROLLING_TERMINAL);
    if (writer < 0) return -1;
    fcntl(writer, SET_DESCRIPTOR_FLAGS, CLOSE_ON_EXEC);
    // The real terminal turns \n into \r\n, once.
    settings now;
    if (tcgetattr(writer, &now) != 0) { close(writer); return -1; }
    now.flags[1] &= ~(terminal_flags)POST_PROCESS;
    if (tcsetattr(writer, 0, &now) != 0) { close(writer); return -1; }
    copy_size(writer);
    return writer;
}

// Returns the end that the program writes to, or -1 when stderr is not a terminal.
int posthog_terminal_open(int *reader, char *path, size capacity) {
    if (!isatty(2)) return -1;
    *reader = posix_openpt(READ_WRITE | NO_CONTROLLING_TERMINAL);
    if (*reader < 0) return -1;
    int writer = prepare(*reader, path, capacity);
    if (writer < 0) close(*reader);
    return writer;
}

// Returns how much was read, 0 when no process has the terminal open, or -1 for nothing yet.
long posthog_terminal_read(int reader, char *into, size capacity, int timeout_ms) {
    copy_size(reader);
    poll_entry entry = { reader, READABLE, 0 };
    if (poll(&entry, 1, timeout_ms) <= 0) return -1;
    long count = read(reader, into, capacity);
    if (count >= 0) return count;
    // Linux fails the read once the last process has closed the terminal.
    return entry.revents & READABLE ? -1 : 0;
}
