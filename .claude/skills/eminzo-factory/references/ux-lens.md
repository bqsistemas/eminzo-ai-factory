# UX lens

<!-- rule: ux-opt-in -->
- **UX is opt-in.** `eminzo-review-ui` covers everyday UX (flow, error messages, states,
  keyboard and screen-reader access), so `ui` alone covers both design and UX. `eminzo-review-ux` is
  routed only by the `interaction` surface (a new interactive flow), and `interaction` also routes `ui`
  (the script adds it, and the visual check runs; for a non-rendered CLI or API flow the UI review is N/A only for the visual part). `interaction` is not allowed in the xs lane (xs never takes a new flow).
