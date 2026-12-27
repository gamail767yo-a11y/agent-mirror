# The cart passed the first check, then closed

In the synthetic shop, a human click on “Add to cart” leaves the badge at 1 and the drawer open. The corresponding WebMCP tool reports success. Its first matching sample looks fine; later the badge goes back to 0 and the drawer closes.

Requiring a **500 ms sampled hold** catches the regression that the first-match check missed. Compare the two screenshots in the native browser report. The test observes the UI at intervals; it does not prove continuous stability or measure the quality of a model.

[Browser report and both screenshots](../proof/sustained-rollback/report.md) · [Comparison results](../proof/verification.json)
