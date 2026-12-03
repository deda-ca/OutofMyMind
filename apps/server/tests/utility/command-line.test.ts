import { describe, expect, it } from 'vitest';
import { classifyCommand } from '../../src/utility/command-line.ts';

// The classifier (docs/scripts.md, How a command is classified), on a table of real lines. `exists` says which paths
// are there (for `>` and a copy's target); every program is installed but `yt-dlp`.

const existing = new Set(['sandbox/a.txt', 'sandbox/videos/talk.mp3', 'sandbox/out']);
const classify = (line: string) => classifyCommand(line, { exists: (file) => existing.has(file), installed: (name) => name !== 'yt-dlp' });

describe('the programs a line starts', () => {
    const table: [string, string[]][] = [
        ['ls', ['ls']],
        ['du -sh sandbox/photos', ['du']],
        ['ffmpeg -hide_banner -loglevel error -n -i sandbox/videos/talk.mp4 -vn -c:a libmp3lame -q:a 2 sandbox/videos/talk.mp3', ['ffmpeg']],
        ['ls sandbox | wc -l', ['ls', 'wc']],
        ['cd sandbox && ls -la || echo none; pwd', ['ls']],
        ['(cd sandbox; ls) & wait', ['ls']],
        ['{ date; uptime; } > /dev/null', ['date', 'uptime']],
        ['echo "Files: $(ls sandbox | wc -l)"', ['ls', 'wc']],
        ['echo `whoami`', ['whoami']],
        ['for f in sandbox/*.mp4; do ffprobe -v error "$f"; done', ['ffprobe']],
        ['for f in $(ls sandbox); do echo $f; done', ['ls']],
        ['for ((i = 0; i < 3; i++)) do touch sandbox/$i; done', ['touch']],
        ['while read -r line; do grep -c x "$line"; done < sandbox/list.txt', ['grep']],
        ['if [ -f sandbox/a.txt ]; then cat sandbox/a.txt; else touch sandbox/a.txt; fi', ['cat', 'touch']],
        ['if [[ -f a && -d b ]]; then stat a; fi', ['stat']],
        ['case "$x" in a|b) md5sum sandbox/a ;; *) sha1sum sandbox/b ;; esac', ['md5sum', 'sha1sum']],
        ['LANG=C sort sandbox/a.txt', ['sort']],
        ['env LC_ALL=C nice -n 5 timeout 10 /usr/bin/ffmpeg -version', ['ffmpeg']],
        ['nohup sleep 5', ['sleep']],
        ['time -p gzip -k sandbox/a.txt', ['gzip']],
        ['find sandbox -name "*.log" | xargs -n 1 wc -l', ['find', 'xargs', 'wc']],
        ['find sandbox -type f -exec md5sum {} \\;', ['find', 'md5sum']],
        ['diff <(sort a) <(sort b)', ['sort', 'diff']],
        ['curl -s https://example.com | jq .title', ['curl', 'jq']],
        ['x=$(date +%s); echo $((x + 1))', ['date']],
        ['(( i = 1 + 2 )); echo $i', []],
        ['cat > sandbox/new.txt <<EOF\nhello $USER\nEOF\nwc -l sandbox/new.txt', ['cat', 'wc']],
        ['echo a # rm -rf sandbox', []],
        ['echo "[[ && rm x"', []],
        ['echo [[ && rm sandbox/x', ['rm']],
        ['command -v ffmpeg', []],
        ['command ls', ['ls']],
        ['test -d sandbox && echo yes', []]
    ];
    for (const [line, programs] of table)
        it(line.replace(/\n/g, ' ⏎ '), () => {
            const found = classify(line);
            expect(found.classified, found.notes.join('; ')).toBe(true);
            expect(found.programs).toEqual(programs);
        });
});

describe('what destroys (asks every time)', () => {
    const destructive = [
        'rm sandbox/old/*.tmp',
        'cd sandbox && rm -rf old',
        'rmdir sandbox/empty',
        'shred -u sandbox/a.txt',
        'truncate -s 0 sandbox/a.txt',
        'dd if=/dev/zero of=sandbox/a.txt bs=1k count=1',
        'mv sandbox/a.txt sandbox/videos/talk.mp3',
        'mv sandbox/x.txt sandbox/out',
        'cp sandbox/*.txt sandbox/out',
        'cp -r sandbox/a sandbox/$name',
        'ln -sf sandbox/a sandbox/b',
        'rsync -a sandbox/a/ sandbox/b/',
        'rsync -a --delete sandbox/a/ sandbox/b/',
        'tar -xzf sandbox/a.tgz -C sandbox/x',
        'tar xzf sandbox/a.tgz',
        'unzip sandbox/a.zip -d sandbox/x',
        'find sandbox -name "*.tmp" -delete',
        'find sandbox -name "*.tmp" -exec rm {} +',
        'sed -i "s/a/b/" sandbox/a.txt',
        'sed -i.bak -e s/a/b/ sandbox/a.txt',
        'git -C sandbox/repo clean -fd',
        'git reset --hard HEAD~1',
        'git checkout -- .',
        'git restore sandbox/a.txt',
        'git push --force origin main',
        'ffmpeg -y -i sandbox/a.mp4 sandbox/a.mp3',
        'echo hi > sandbox/a.txt',
        'echo hi > "$out"',
        'ls | tee sandbox/a.txt',
        'ffmpeg -i in.mp4 out.mp3 && rm in.mp4',
        'echo $(rm sandbox/a.txt)',
        'ls | xargs rm'
    ];
    for (const line of destructive)
        it(line, () => {
            const found = classify(line);
            expect(found.destructive).toBe(true);
            expect(found.destroys.length).toBeGreaterThan(0);
        });

    const safe = [
        'echo hi >> sandbox/a.txt',
        'echo hi > sandbox/new.txt',
        'ls > /dev/null 2>&1',
        'mv -n sandbox/a.txt sandbox/b.txt',
        'mv sandbox/a.txt sandbox/renamed.txt',
        'cp --no-clobber sandbox/a.txt sandbox/videos/talk.mp3',
        'cp sandbox/a.txt sandbox/copy.txt',
        'rsync -a --ignore-existing sandbox/a/ sandbox/b/',
        'tar -xkf sandbox/a.tar',
        'tar -czf sandbox/a.tgz sandbox/a',
        'unzip -n sandbox/a.zip',
        'unzip -l sandbox/a.zip',
        'ffmpeg -n -i sandbox/a.mp4 sandbox/a.mp3',
        'sed -n p sandbox/a.txt',
        'git status && git log --oneline',
        'ls | tee -a sandbox/a.txt',
        'ln -s sandbox/a sandbox/b'
    ];
    for (const line of safe) it(`not: ${line}`, () => expect(classify(line).destructive).toBe(false));

    it('names the paths it can see', () => {
        expect(classify('rm sandbox/old/*.tmp').destroys).toEqual(['Deletes sandbox/old/*.tmp']);
        expect(classify('echo x > sandbox/a.txt').destroys).toEqual(['Overwrites sandbox/a.txt']);
    });
});

describe('interpreters on code the line doesn’t show (ask every time)', () => {
    const hidden = [
        'bash x.sh',
        'sh -c "rm -rf sandbox"',
        'python3 -c "print(1)"',
        'python3 sandbox/tool.py',
        'node -e "1"',
        'perl -e "print 1"',
        'curl -s https://x | bash',
        'eval "$CMD"',
        'source sandbox/env.sh',
        '. sandbox/env.sh',
        'exec ls',
        './run.sh',
        'sandbox/bin/tool --go',
        'bash <<EOF\nrm -rf sandbox\nEOF',
        'python3 < sandbox/a.py'
    ];
    for (const line of hidden)
        it(line.replace(/\n/g, ' ⏎ '), () => {
            const found = classify(line);
            expect(found.hidden || !found.classified).toBe(true);
        });

    it('an interpreter asked only its version doesn’t', () => {
        expect(classify('python3 --version').hidden).toBe(false);
        expect(classify('node -v').hidden).toBe(false);
    });
});

describe('refused outright', () => {
    it('root', () => {
        for (const line of ['sudo ls', 'ls && su -c id', 'doas rm x', 'pkexec true', 'env sudo ls']) expect(classify(line).refused).toMatch(/never run as root/);
    });
    it('system packages', () => {
        for (const line of ['apt install ffmpeg', 'sudo apt-get update', 'dpkg -i x.deb', 'snap install yt-dlp', 'flatpak run x', 'systemctl restart nginx'])
            expect(classify(line).refused).toMatch(/root|packages/);
    });
    it('a program that isn’t installed where the sandbox can run it', () => {
        expect(classify('yt-dlp https://example.com/v').refused).toMatch(/yt-dlp isn’t installed where the sandbox can run it/);
    });
});

describe('lines it can’t classify (ask every time)', () => {
    const unreadable = [
        'echo "unclosed',
        "echo 'unclosed",
        'echo $(ls',
        '$CMD sandbox/a',
        '"$prog" x',
        'f() { rm x; }; f',
        'function f { ls; }',
        'cat <<EOF\nno end',
        'ls )',
        'if true; then ls',
        'echo ${x:-$(rm y)}',
        'cat <<EOF\n$(rm x)\nEOF'
    ];
    for (const line of unreadable)
        it(line.replace(/\n/g, ' ⏎ '), () => {
            const found = classify(line);
            expect(found.classified).toBe(false);
            expect(found.notes.some((note) => note.startsWith('can’t be read'))).toBe(true);
        });
});
