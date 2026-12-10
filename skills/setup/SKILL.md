---
name: setup
description: Help users open their first GitHub Actions workflow in Daggler and understand the relationship between its jobs.
---

# Set up Daggler

Call `open_example_workflow` when someone wants a quick tour. Open the supplied example, ask them to select a job, and explain which jobs its `needs` dependencies require to finish first. Label the example as supplied demo data.

When the user opens a GitHub Actions YAML file in a host that supports Daggler's file view, use the graph and diagnostics from that view. With YAML the user provides in chat, call `validate_workflow` and summarize the findings. Explain that these checks inspect workflow structure and dependencies. A clean result does not establish a passing CI run.

Keep setup within the user's requested scope. Never ask for a token, secret, or private key. For live GitHub runs, explain that this version supports static inspection.
