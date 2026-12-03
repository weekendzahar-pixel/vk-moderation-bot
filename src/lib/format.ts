/**
 * Форматирование текста сообщений ВК (жирный, курсив) через параметр format_data.
 *
 * Смещения считаются в кодовых единицах UTF-16 — это ровно то, что возвращает
 * `String.prototype.length` в JavaScript, поэтому эмодзи учитываются правильно.
 */

export type FormatItem = { type: "bold" | "italic" | "underline"; offset: number; length: number };

export type FormattedText = { text: string; items: FormatItem[] };

export class RichText {
  private value = "";
  private marks: FormatItem[] = [];

  /** Обычный текст. */
  add(text: string): this {
    this.value += text;
    return this;
  }

  bold(text: string): this {
    return this.mark("bold", text);
  }

  italic(text: string): this {
    return this.mark("italic", text);
  }

  private mark(type: FormatItem["type"], text: string): this {
    if (text.length > 0) this.marks.push({ type, offset: this.value.length, length: text.length });
    this.value += text;
    return this;
  }

  /** Готовый текст: хвостовые пробелы срезаются (ВК всё равно их отрежет), разметка подрезается. */
  build(): FormattedText {
    const text = this.value.replace(/\s+$/u, "");
    const items = this.marks
      .filter((item) => item.offset < text.length)
      .map((item) => ({ ...item, length: Math.min(item.length, text.length - item.offset) }));
    return { text, items };
  }
}

export function plainText(text: string): FormattedText {
  return { text, items: [] };
}
