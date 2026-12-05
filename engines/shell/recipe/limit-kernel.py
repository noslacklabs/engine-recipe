"""Instrument the pinned x86 guest's quota denial sites for the private VMM.
Port 0xEA20 is supervisor-only on this guest. The first event ends the case.
Applied only to the pinned archive in an ephemeral build tree.
"""
from pathlib import Path
import sys

root = Path(sys.argv[1])
def edit(file, replacements):
    path = root / file
    src = path.read_text()
    for before, after in replacements:
        if src.count(before) != 1:
            raise ValueError((file, before))
        src = src.replace(before, after)
    path.write_text(src)

def event(n):
    return f'asm volatile("outb %0, %w1" : : "a" ((unsigned char){n}), "Nd" ((unsigned short)0xea20));'

edit('mm/shmem.c', [
    ('sbinfo->max_blocks, pages))\n\t\t\tgoto unacct;', 'sbinfo->max_blocks, pages)) {\n\t\t\t'+event(2)+'\n\t\t\tgoto unacct;\n\t\t}'),
    ('if (sbinfo->free_ispace < BOGO_INODE_SIZE) {','if (sbinfo->free_ispace < BOGO_INODE_SIZE) {\n\t\t\t\t'+event(3))])
edit('fs/attr.c', [('out_sig:\n\tsend_sig(SIGXFSZ', 'out_sig:\n\tif (rlimit(RLIMIT_FSIZE) == 4194304)\n\t\t'+event(1)+'\n\tsend_sig(SIGXFSZ')])
edit('fs/read_write.c', [('if (pos >= limit) {\n\t\t\tsend_sig(SIGXFSZ',
    'if (limit == 4194304 && (pos >= limit || *count > limit - pos))\n\t\t\t'+event(1)+'\n\t\tif (pos >= limit) {\n\t\t\tsend_sig(SIGXFSZ')])
edit('kernel/cgroup/pids.c', [('if (err)\n\t\tpids_event(pids, pids_over_limit);',
    'if (err) {\n\t\t'+event(4)+'\n\t\tpids_event(pids, pids_over_limit);\n\t}')])
# The engine treats the first denied memory charge as the case limit.
edit('mm/memcontrol.c', [('memcg_memory_event(mem_over_limit, MEMCG_MAX);\n\traised_max_event = true;',
    event(5)+'\n\tmemcg_memory_event(mem_over_limit, MEMCG_MAX);\n\traised_max_event = true;'),
    ('if (!raised_max_event)\n\t\tmemcg_memory_event(mem_over_limit, MEMCG_MAX);',
    'if (!raised_max_event) {\n\t\t'+event(5)+'\n\t\tmemcg_memory_event(mem_over_limit, MEMCG_MAX);\n\t}')])
