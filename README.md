# Docscan

**A document scanner in the browser.** Take a photo of a page and get a flat, clean scan, then save several pages as one PDF. The computer vision is written from scratch: no OpenCV, no libraries, and nothing leaves your device.

**Open it:** https://f260516-hub.github.io/docscan/ (on a phone, "Take or choose a photo" opens the camera; "Try a sample" works anywhere)

## The pipeline

| Step | Function | What it does |
|---|---|---|
| Grayscale and downscale | `toGray`, `downscale` | Luma conversion, box-filter downsampling to about 320 px for fast detection |
| Smoothing | `gaussianBlur` | Separable Gaussian kernel |
| Edges | `canny` | Sobel gradients, non-maximum suppression along the gradient direction, double threshold chosen from the gradient distribution, hysteresis |
| Lines | `houghLines` | Hough transform in (θ, ρ) space with peak suppression |
| Page outline | `findDocument` | Tries pairs of near-parallel lines crossing at a large angle; keeps convex quadrilaterals covering at least 12% of the image; scores each by **area × edge support along its sides × brightness contrast across its sides**, so table textures and shadows lose to the real page |
| Perspective correction | `homography`, `warpPerspective` | Solves the 3×3 homography from four point pairs (direct linear transform with Gaussian elimination) and resamples with bilinear interpolation; output size is the average of opposite sides, so the page keeps its shape |
| Clean-up | `sauvola`, `autoContrast` | **Sauvola adaptive thresholding** with integral images (O(1) per pixel) gives crisp black text even when one side of the page is in shadow; colour mode stretches each channel between its 2nd and 98th percentile, which also removes colour casts |
| PDF | `src/pdf.js` | A hand-written PDF 1.4 file: one JPEG per page (DCTDecode), page size from the image's aspect ratio, correct cross-reference table |

You can always drag the corners to fix the outline before flattening.

## Tests

`npm test` runs 11 tests on synthetic images:

- the homography maps four points exactly, and its inverse undoes it
- corners are ordered top-left, top-right, bottom-right, bottom-left from any input order
- Canny finds a step edge within 2 pixels and the Hough transform recovers the line
- **a page in perspective on a textured table is found with every corner within 8 pixels**
- a blank image reports no page
- the warp flattens the page (over 97% of output pixels are page, not table) with the right size
- **Sauvola binarisation under a strong lighting gradient has under 2% pixel error**
- auto contrast reaches the full range
- the PDF starts and ends correctly and every cross-reference offset points to its object

## Run locally

```bash
python3 -m http.server 8000   # open http://localhost:8000
npm test
```

## Built with AI

This project was built openly with AI.

- **Aoun** chose the project, set the goals (real computer vision without libraries, useful on a phone, PDF output, tested) and directs the work.
- **Claude** (Anthropic's AI assistant) wrote the algorithms, the app, the tests and this README.
- Tests run on every push with GitHub Actions.

## License

MIT
