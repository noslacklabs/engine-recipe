// The v86 snapshot bitmap covers every RAM page. Restore contiguous ranges in
// one write each, avoiding the initial clear of pages overwritten immediately.
export function restorePages(bitmap, packed) {
    const pages = this.mem8.length >>> 12;
    let page = 0, offset = 0;
    while (page < pages) {
        const start = page, present = bitmap.get(page);
        while (++page < pages && Boolean(bitmap.get(page)) === Boolean(present)) {}
        const from = start * 4096, end = page * 4096;
        if (present) {
            const next = offset + end - from;
            if (next > packed.length) throw Error('short snapshot');
            this.mem8.set(packed.subarray(offset,next),from);
            offset = next;
        } else {
            this.mem8.fill(0,from,end);
        }
    }
    if (offset !== packed.length) throw Error('trailing snapshot pages');
}
