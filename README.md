# Intent Desk

A local support-ticket router for 77 banking intents. It suggests a category, shows the three nearest training examples and saves uncertain messages to a human review queue. No account access or transactions are involved.

## Try it

With uv, make and curl installed, run from the project directory.

```sh
make demo
make test
make view
```

Open [Intent Desk](http://127.0.0.1:8097/). Try **Card Delivery** and then **Declined Payment**. The second sample reached review in the reference run. Select the correct intent under **Review Queue**, save the correction and export the feedback CSV. Use fictional text only. The API blocks some obvious identifiers, but cannot remove all personal information. Review rows persist in local SQLite.

The first run downloads checksum-pinned public inputs and sets up Python 3.12. Subsequent runs reuse the cached embeddings. Use `make view PORT=8101` to change ports. The interactive API reference is at [/docs](http://127.0.0.1:8097/docs).

## Evidence

| Measure | Held-out result |
| --- | ---: |
| Test messages | 3,080 |
| Word and character TF-IDF baseline | 90.19% accuracy |
| TF-IDF plus MiniLM | 92.86% accuracy |
| Macro F1 | 0.9285 |
| Automatically routed | 2,940 of 3,080 (95.45%) |
| Correct among auto-routes | 2,791 of 2,940 (94.93%) |
| Deferred for review | 140 |

The hybrid model gained **2.66 percentage points**. The router still sent 149 messages to the wrong category. The 95% precision target on development data was narrowly missed on the test set. Human corrections are excluded from these scores. [Evaluation JSON](results/evaluation.json) contains the threshold sweep, frequent confusions and timing. Latency is the 95th percentile over 100 warm, single-message CPU calls without HTTP or database writes. Hardware affects it.

## Design

- **Data isolation.** [Split preparation](desk/dataset.py) normalizes case and punctuation, removes duplicate or conflicting training questions and drops training copies of 25 normalized texts shared with the official test set. The complete test set stays intact. There are 7,956 fit examples, 995 for temperature scaling and 995 for threshold selection.
- **Local inference.** [ONNX MiniLM](desk/encoder.py) uses a frozen quantized encoder, masked mean pooling and L2 normalization. [Training](desk/train.py) compares linear SVMs on sparse and combined features, calibrates scores with a single temperature and tests the exported model against offline decisions. Inference loads the saved fit examples, weights and embeddings without opening test data.
- **Human review.** [Routing](desk/model.py) requires both a confidence of at least 0.41 and a nearest-example cosine similarity of at least 0.6932 on this run. A correct answer can still be deferred. This is an in-domain benchmark. Unrelated inputs and unfamiliar language can produce confident mistakes.
- **Feedback.** [FastAPI](desk/api.py) exposes routing, evaluation, queue and export endpoints. [SQLite](desk/queue.py) prevents simultaneous reviewers from silently overwriting one another. Feedback stays separate from model training. The app is an unauthenticated loopback demo.

## Attribution

[Banking77](https://github.com/PolyAI-LDN/task-specific-datasets/tree/master/banking_data) by PolyAI, Casanueva et al. (2020), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Training rows are filtered, split and transformed. The frozen [all-MiniLM-L6-v2](https://huggingface.co/sentence-transformers/all-MiniLM-L6-v2) encoder is distributed under [Apache 2.0](https://www.apache.org/licenses/LICENSE-2.0). Neither the dataset nor the pretrained weights are bundled.
