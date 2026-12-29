// Declares what it uses itself: a cross build has no headers for its target's libc.
typedef __UINTPTR_TYPE__ uptr;
typedef __UINT64_TYPE__ u64;

// Weak, because musl has no backtrace: there it is null.
extern int backtrace(void **out, int size) __attribute__((weak));

// The size of a pthread_attr_t is at most 64 bytes on 64-bit Linux.
typedef union { char bytes[128]; uptr align; } attributes;
extern uptr pthread_self(void);
extern int pthread_getattr_np(uptr thread, attributes *out);
extern int pthread_attr_getstack(const attributes *from, void **start, uptr *size);
extern int pthread_attr_destroy(attributes *of);

static int stack_range(uptr *start, uptr *end) {
    attributes found;
    void *lowest = 0;
    uptr size = 0;
    if (pthread_getattr_np(pthread_self(), &found) != 0) return 0;
    int known = pthread_attr_getstack(&found, &lowest, &size) == 0;
    pthread_attr_destroy(&found);
    *start = (uptr)lowest;
    *end = *start + size;
    return known;
}

// Blood keeps frame pointers in every build. A frame starts with the caller's frame pointer and
// the return address, on x86-64 and arm64 alike. C code may use the register for something else, so
// the walk stays inside this thread's stack and only goes outward.
static int walk(uptr frame, u64 *out, int size) {
    uptr start, end;
    if (!stack_range(&start, &end) || frame < start) return 0;
    int count = 0;
    while (count < size && frame % sizeof(uptr) == 0 && frame < end && end - frame >= 2 * sizeof(uptr)) {
        const uptr *record = (const uptr *)frame;
        if (record[1] == 0) break;
        out[count++] = record[1];
        if (record[0] <= frame) break;
        frame = record[0];
    }
    return count;
}

__attribute__((noinline)) int posthog_backtrace(u64 *out, int size) {
    if (backtrace) return backtrace((void **)out, size);
    return walk((uptr)__builtin_frame_address(0), out, size);
}
