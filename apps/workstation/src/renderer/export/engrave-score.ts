import { VerovioToolkit } from 'verovio/esm';
import createVerovioModule from 'verovio/wasm';

export async function engraveScore(xml: string): Promise<Blob[]> {
  const toolkit = new VerovioToolkit(await createVerovioModule());
  try {
    // Page units are tenths of a millimetre. The print stylesheet reserves the title and footer.
    toolkit.setOptions({
      inputFrom: 'musicxml',
      pageWidth: 1900,
      pageHeight: 2590,
      pageMarginLeft: 0,
      pageMarginRight: 0,
      pageMarginTop: 20,
      pageMarginBottom: 20,
      header: 'none',
      footer: 'none',
      breaks: 'auto',
      svgViewBox: true,
      justifyVertically: false,
      scale: 100,
      xmlIdSeed: 1,
    });
    if (!toolkit.loadData(xml)) throw new Error('Invalid score');
    const count = toolkit.getPageCount();
    if (!count) throw new Error('Empty score');
    return Array.from({ length: count }, (_, index) => {
      const svg = toolkit.renderToSVG(index + 1);
      if (!svg.includes('<svg')) throw new Error('Missing score page');
      return new Blob([svg], { type: 'image/svg+xml' });
    });
  } finally {
    toolkit.destroy();
  }
}
