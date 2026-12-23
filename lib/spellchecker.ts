import dictionaryEn, { Dictionary } from 'dictionary-en';
import dictionaryEnAu from 'dictionary-en-au';
import dictionaryEnCa from 'dictionary-en-ca';
import dictionaryEnGb from 'dictionary-en-gb';
import dictionaryEnZa from 'dictionary-en-za';
import dictionaryVi from 'dictionary-vi';
import fs from 'fs-extra';
import assign from 'lodash/assign.js';
import every from 'lodash/every.js';
import type { Paragraph, PhrasingContent, Root } from 'mdast';
import { rehype } from 'rehype';
import rehypeRetext from 'rehype-retext';
import { remark } from 'remark';
import frontmatter from 'remark-frontmatter';
import remarkRetext from 'remark-retext';
import { retext } from 'retext';
import emoji from 'retext-emoji';
import indefiniteArticle from 'retext-indefinite-article';
import repeatedWords from 'retext-repeated-words';
import spell from 'retext-spell';
import syntaxMentions from 'retext-syntax-mentions';
import syntaxUrls from 'retext-syntax-urls';
import { visit } from 'unist-util-visit';
import { VFile as VFileClass } from 'vfile';
import type { VFileMessage } from 'vfile-message';

type VFile = InstanceType<typeof VFileClass>;

import { FrontmatterConfig, frontmatterFilter } from './frontmatter-filter.js';
import { isHtmlFile } from './is-html-file.js';
import { isMarkdownFile } from './is-markdown-file.js';

function buildSpellchecker({
  dictionary,
  suggestions,
  plugins,
}: {
  dictionary: Dictionary;
  suggestions: boolean;
  plugins: (string | FrontmatterConfig)[];
}) {
  const spellchecker = retext().use(emoji);

  if (plugins.includes('indefinite-article')) {
    spellchecker.use(indefiniteArticle);
  }

  if (plugins.includes('repeated-words')) {
    spellchecker.use(repeatedWords);
  }

  if (plugins.includes('syntax-mentions')) {
    spellchecker.use(syntaxMentions);
  }

  if (plugins.includes('syntax-urls')) {
    spellchecker.use(syntaxUrls);
  }

  if (plugins.includes('spell')) {
    spellchecker.use(spell, {
      dictionary,
      max: suggestions ? Infinity : -1,
    });
  }

  return spellchecker;
}

function separateImageAltTexts() {
  return (tree: Root) => {
    visit(tree, 'paragraph', (node: Paragraph) => {
      const children: PhrasingContent[] = [];

      for (const child of node.children) {
        children.push(child);

        if (child.type === 'image' || child.type === 'imageReference') {
          const end = child.position?.end;
          const offset = end?.offset;

          if (end && typeof offset === 'number' && offset > 0) {
            // Adjacent images are converted to one sentence by remark-retext, so
            // their alt texts look like consecutive words to retext-repeated-words.
            // Marking the image's closing character as source adds a boundary
            // without skipping spellchecking inside the alt text.
            children.push({
              type: 'inlineCode',
              value: '',
              position: {
                start: {
                  line: end.line,
                  column: end.column - 1,
                  offset: offset - 1,
                },
                end: { ...end },
              },
            });
          }
        }
      }

      node.children = children;
    });
  };
}

function buildMarkdownSpellchecker({
  plugins,
  spellchecker,
}: {
  plugins: (string | FrontmatterConfig)[];
  spellchecker: unknown;
}) {
  const markdownSpellchecker = remark();

  const frontmatterOptions = plugins.filter(
    (plugin: string | FrontmatterConfig) => typeof plugin !== 'string',
  ) as FrontmatterConfig[];
  if (frontmatterOptions.length > 0) {
    markdownSpellchecker
      .use(frontmatter, ['yaml', 'toml'])
      .use(frontmatterFilter, frontmatterOptions[0].frontmatter);
  }

  return markdownSpellchecker
    .use(separateImageAltTexts)
    .use(remarkRetext, spellchecker);
}

function buildHtmlSpellchecker(spellchecker: unknown) {
  // TODO: Avoid using any.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return rehype().use(rehypeRetext, spellchecker as any);
}

function getDictionary(language: string) {
  switch (language) {
    case 'en-AU':
      return dictionaryEnAu;
    case 'en-CA':
      return dictionaryEnCa;
    case 'en-GB':
      return dictionaryEnGb;
    case 'en-US':
      return dictionaryEn;
    case 'en-ZA':
      return dictionaryEnZa;
    case 'vi':
      return dictionaryVi;
    default:
      throw new Error(`Unknown language ${language}`);
  }
}

export class Spellchecker {
  private spellchecker: { process(file: VFile): Promise<VFile> };

  private markdownSpellchecker: { process(file: VFile): Promise<VFile> };

  private htmlSpellchecker: { process(file: VFile): Promise<VFile> };

  private ignoreRegexes: RegExp[];

  private personalDictionary: RegExp[];

  constructor({
    language,
    personalDictionary,
    ignoreRegexes,
    suggestions,
    plugins,
  }: {
    language: string;
    personalDictionary: RegExp[];
    ignoreRegexes: RegExp[];
    suggestions: boolean;
    plugins: (string | FrontmatterConfig)[];
  }) {
    const dictionary = getDictionary(language);
    this.spellchecker = buildSpellchecker({ dictionary, suggestions, plugins });
    this.markdownSpellchecker = buildMarkdownSpellchecker({
      plugins,
      spellchecker: this.spellchecker,
    });
    this.htmlSpellchecker = buildHtmlSpellchecker(this.spellchecker);
    this.ignoreRegexes = ignoreRegexes;
    this.personalDictionary = personalDictionary;
  }

  async checkSpelling(filePath: string) {
    const spellcheckerForFileType = this.getSpellcheckerForFileType(filePath);

    const excludeBlockRe =
      /(<!--\s*spellchecker-disable\s*-->([\S\s]*?)<!--\s*spellchecker-enable\s*-->)/gi;

    const contents = (await fs.readFile(filePath)).toString();
    const contentsWithoutExcludes = contents.replace(excludeBlockRe, '');
    const contentsWithoutVariationSelectors = contentsWithoutExcludes.replace(
      /[\uFE0E\uFE0F]/g,
      '',
    );

    const file = new VFileClass({
      value: contentsWithoutVariationSelectors,
      path: filePath,
    });
    const result = await spellcheckerForFileType.process(file);
    return assign({}, result, {
      messages: result.messages.filter(({ actual }: VFileMessage) => {
        if (actual === undefined) return false;

        const doesNotMatch = (regex: RegExp) => !regex.test(actual);
        return (
          every(this.ignoreRegexes, doesNotMatch) &&
          every(this.personalDictionary, doesNotMatch)
        );
      }),
    });
  }

  private getSpellcheckerForFileType(filePath: string) {
    if (isMarkdownFile(filePath)) return this.markdownSpellchecker;

    if (isHtmlFile(filePath)) return this.htmlSpellchecker;

    return this.spellchecker;
  }
}
