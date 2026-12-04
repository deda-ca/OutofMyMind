import { describe, expect, it } from 'vitest';
import { messageImagePath, messageImagePaths } from '../index.ts';

// Workspace images in messages (docs/workspace.md, In a conversation): the path rule the client shows them by and the
// server pushes them to the phone by.

describe('the workspace image a src names', () => {
    it('reads a path from the top of the workspace', () => {
        expect(messageImagePath('recipes/images/soup.jpg')).toBe('recipes/images/soup.jpg');
        expect(messageImagePath('/recipes/soup.PNG')).toBe('recipes/soup.PNG');
        expect(messageImagePath('./recipes/./a/../soup.webp')).toBe('recipes/soup.webp');
        expect(messageImagePath('my%20photos/cat.jpg?v=2#top')).toBe('my photos/cat.jpg');
        expect(messageImagePath('photos\\cat.gif')).toBe('photos/cat.gif');
    });

    it('never names an address, a path out of the workspace, or a file that isn’t an image', () => {
        expect(messageImagePath('https://example.com/a.png')).toBeNull();
        expect(messageImagePath('data:image/png;base64,AAAA')).toBeNull();
        expect(messageImagePath('//example.com/a.png')).toBeNull();
        expect(messageImagePath('../secret.png')).toBeNull();
        expect(messageImagePath('a/../../secret.png')).toBeNull();
        expect(messageImagePath('%2e%2e/secret.png')).toBeNull();
        expect(messageImagePath('recipes/soup.md')).toBeNull();
        expect(messageImagePath('drawing.svg')).toBeNull();
        expect(messageImagePath('.png')).toBeNull();
        expect(messageImagePath('')).toBeNull();
    });
});

describe('the workspace images a message shows', () => {
    it('finds each once, in order, and skips web images and links', () => {
        const text = 'Saved ![Soup](recipes/soup.jpg "hot") and ![web](https://x.test/a.png), [a link](notes/b.png), ![again](/recipes/soup.jpg) ![b](<my photos/cat.png>)';
        expect(messageImagePaths(text)).toEqual(['recipes/soup.jpg', 'my photos/cat.png']);
    });

    it('finds none in plain text', () => {
        expect(messageImagePaths('No images here.')).toEqual([]);
    });

    it('waits for the end of one still being written', () => {
        expect(messageImagePaths('Here: ![Soup](recipes/soup.png')).toEqual([]);
        expect(messageImagePaths('Here: ![Soup](recipes/soup.png)')).toEqual(['recipes/soup.png']);
    });
});
