interface FormChallenge extends HTMLElement {
  verify(): Promise<{ payload: string } | null>;
  reset(): void;
}

export class FormDelivery extends HTMLElement {
  private listeners?: AbortController;

  connectedCallback() {
    const form = this.closest('form');
    const widget = this.querySelector<FormChallenge>('altcha-widget');
    const status = this.querySelector('output');
    if (!form || !widget || !status) return;

    this.listeners?.abort();
    this.listeners = new AbortController();
    const { signal } = this.listeners;
    let sending = false;

    form.addEventListener(
      'submit',
      async (event) => {
        event.preventDefault();
        if (sending || !form.reportValidity()) return;

        const fields = new FormData(form, event.submitter);
        const button = event.submitter;
        sending = true;
        form.setAttribute('aria-busy', 'true');
        button?.setAttribute('disabled', '');
        status.textContent = this.dataset.sending ?? 'Sending…';
        try {
          // Verify after native field validation. Starting earlier can block
          // a fast submit on the widget's invisible, still-pending checkbox.
          const token = (await widget.verify())?.payload;
          if (!token) throw new Error('Verification failed');
          fields.set('altcha', token);

          // The endpoint accepts flat text fields. Preserve repeated choices.
          const values = new Map<string, string>();
          for (const [key, value] of fields) {
            if (typeof value !== 'string')
              throw new Error('File upload unsupported');
            values.set(
              key,
              values.has(key) ? values.get(key) + ', ' + value : value,
            );
          }
          const response = await fetch('/psapi-internal-v1/forms/submit', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(Object.fromEntries(values)),
            signal,
          });
          if (!response.ok || (await response.json()).success !== true) {
            throw new Error('Submission failed');
          }
          form.reset();
          status.textContent = this.dataset.success ?? 'Message sent.';
        } catch {
          // Preserve the visitor's fields and take a new challenge on retry.
          widget.reset?.();
          status.textContent =
            this.dataset.error ?? 'Could not send. Please try again.';
        } finally {
          sending = false;
          form.removeAttribute('aria-busy');
          button?.removeAttribute('disabled');
        }
      },
      { signal },
    );
  }

  disconnectedCallback() {
    this.listeners?.abort();
  }
}
