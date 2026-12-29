"""Configuration, credentials and pricing.

No secret is ever hard-coded here. A key is read at runtime from the environment,
a local .env file that is gitignored, or the operating system's password store.
"""

from __future__ import annotations

import os
from dataclasses import dataclass, field
from pathlib import Path

from . import credentials, settings
from .providers import (
    DEFAULT_PROVIDER,
    GEMINI_BASE_URL,
    PROVIDERS,
    Provider,
    default_reasoning,
    get_provider,
    infer_provider,
    known_price,
)

DEFAULT_MODEL = PROVIDERS[DEFAULT_PROVIDER].default_model


def get_base_url(explicit: str | None = None) -> str:
    """Resolve the endpoint from a flag or the environment, else Gemini's."""
    if explicit:
        return explicit.strip()
    load_dotenv()
    for name in ("BMID_BASE_URL", "OPENAI_BASE_URL"):
        value = os.environ.get(name, "").strip()
        if value:
            return value
    return GEMINI_BASE_URL


def resolve_endpoint(provider: str | None = None,
                     base_url: str | None = None) -> tuple[Provider, str]:
    """Which provider to talk to, and at what URL.

    An explicit --base-url wins, and names its provider unless --provider is also
    given. Then --provider or $BMID_PROVIDER, at that provider's own URL. Then
    $BMID_BASE_URL. Then the provider chosen on the setup page. Gemini is the
    default, as it was before providers existed.
    """
    load_dotenv()
    provider = provider or os.environ.get("BMID_PROVIDER", "").strip() or None
    if base_url:
        spec = get_provider(provider) if provider else infer_provider(base_url)
        return spec, base_url.strip()
    if provider:
        spec = get_provider(provider)
        url = spec.base_url or get_base_url()
        if url == GEMINI_BASE_URL and spec.id != "gemini":
            raise ValueError(f"{spec.name} needs an endpoint: pass --base-url or set "
                             "BMID_BASE_URL.")
        return spec, url
    url = get_base_url()
    if url == GEMINI_BASE_URL:            # nothing in the environment: the saved choice
        saved = PROVIDERS.get(settings.load().provider)
        if saved and saved.base_url:
            return saved, saved.base_url
    return infer_provider(url), url

# Used when a Gemini model is not in the price table: the current Flash rate.
# Override per run with --price-in / --price-out.
PRICES: dict[str, tuple[float, float]] = PROVIDERS["gemini"].models
FALLBACK_PRICE = (0.75, 3.75)


def load_dotenv(start: Path | None = None) -> None:
    """Load KEY=VALUE lines from the nearest .env into os.environ.

    Deliberately tiny: no dependency, and it never overwrites a variable that is
    already set, so a real environment variable always wins over the file.
    """
    here = (start or Path.cwd()).resolve()
    for folder in (here, *here.parents):
        env = folder / ".env"
        if not env.is_file():
            continue
        for raw in env.read_text(encoding="utf-8").splitlines():
            line = raw.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, _, value = line.partition("=")
            key = key.strip()
            value = value.strip().strip("'\"")
            if key and key not in os.environ:
                os.environ[key] = value
        return


def get_model(explicit: str | None = None, provider: str | None = None) -> str:
    """Resolve the model name: --model, then $BMID_MODEL, then the model saved on the
    setup page for this provider, then the provider's default ("" if it has none).
    Without a provider, Gemini's default, as before providers existed."""
    if explicit:
        return explicit.strip()
    load_dotenv()
    value = os.environ.get("BMID_MODEL", "").strip()
    if value:
        return value
    if provider is None:
        return DEFAULT_MODEL
    saved = settings.load()
    if saved.provider == provider and saved.model:
        return saved.model
    return get_provider(provider).default_model or ""


def find_api_key(provider: str = DEFAULT_PROVIDER) -> tuple[str | None, str]:
    """(key, where it came from) for one provider.

    Only that provider's own variables are read: before 1.5 the Gemini key was
    read first whatever the endpoint, so it could be sent to OpenAI's server.
    """
    spec = get_provider(provider)
    load_dotenv()
    for name in spec.key_env:
        value = os.environ.get(name, "").strip()
        if value:
            return value, name
    stored = credentials.stored_key(spec.id)
    if stored:
        return stored, "password store"
    return None, ""


def get_api_key(explicit: str | None = None,
                provider: str = DEFAULT_PROVIDER) -> str | None:
    """Resolve the API key. Never logs or returns it anywhere user-visible."""
    if explicit:
        return explicit.strip()
    return find_api_key(provider)[0]


def key_choice(provider: str, name: str | None = None) -> tuple[str, str]:
    """(name, tier) of the saved key a run will use; ("", "") if it is another kind of key,
    such as one in an environment variable, which the tool knows nothing about."""
    if name:
        chosen = credentials.named_key(get_provider(provider).id, name)
    elif find_api_key(provider)[1] == "password store":
        chosen = credentials.active_key(get_provider(provider).id)
    else:
        chosen = None
    return (chosen.name, chosen.tier) if chosen else ("", "")


# Google publishes no free-tier numbers and changes them; this is a cautious guess that a
# run should stay under them. A faster key is one the person has not marked free.
FREE_RPM = 5


def pace(local: bool, key_tier: str = "") -> tuple[int, int]:
    """(pages at once, requests a minute) for a run. A local server reads one page at a
    time and has no rate limit; a free key has a low one."""
    if local:
        return 1, 0
    return (1, FREE_RPM) if key_tier == "free" else (3, 60)


def check_tier(spec, tier: str | None) -> str | None:
    if tier == "free" and not spec.free_tier:
        raise ValueError(f"{spec.name} has no free tier here.")
    return tier


def redact(key: str | None) -> str:
    """Show only enough of a key to confirm which one is loaded."""
    if not key:
        return "(none)"
    return key[:6] + "..." + key[-4:] if len(key) > 14 else "(set)"


@dataclass
class Options:
    """Everything one conversion run needs. The CLI and the wizard both build this."""

    pdf: Path
    output: Path
    work_dir: Path | None = None
    pages: str | None = None
    title: str | None = None          # the output's # heading; default: the PDF's file name

    model: str = DEFAULT_MODEL
    reasoning: str | None = None      # None: the model's own default (thinking_level)
    api_key: str | None = None
    key_name: str = ""                # the saved key in use, if it is one
    key_tier: str = ""                # free | paid | "" (see credentials.py)
    base_url: str = GEMINI_BASE_URL
    provider: str | None = None       # a PROVIDERS id; None: inferred from base_url

    dpi: int = 200
    max_edge: int = 1568
    min_chars: int = 120
    min_figure_pt: float = 60.0
    figure_pad: float = 22.0
    # Pages with a text layer and images too small to be figures (usually equations
    # set as pictures) go to full-page vision. True keeps them on the free text path.
    ignore_small_images: bool = False

    workers: int = 3
    rpm: int = 60

    budget_usd: float = 0.0
    price_in: float | None = None
    price_out: float | None = None
    estimate: int = 0

    no_vision: bool = False
    save_images: bool = True
    ocr_fallback: bool = True
    # A page the model refuses to transcribe (recitation filter) gets checked study notes
    # in the model's own words instead (notes.py); local OCR only if those fail too.
    study_notes: bool = True
    fresh: bool = False
    # Ask the model again instead of reusing its cached answer ("transcribe this page
    # again" on the setup page). Pays for every page it redoes.
    ask_again: bool = False
    # Text a person cannot see (white, tiny, off the page, covered) is left out of the
    # Markdown, with a note where it was (screen.py). True keeps it: the person chooses.
    keep_hidden: bool = False

    def resolved_work_dir(self) -> Path:
        return self.work_dir or self.output.parent / (self.output.stem + "_work")

    def assets_dir(self) -> Path:
        return self.output.parent / (self.output.stem + "_assets")

    def is_gemini(self) -> bool:
        if self.provider:
            return self.provider == "gemini"
        return self.base_url.rstrip("/") == GEMINI_BASE_URL.rstrip("/")

    def provider_spec(self) -> Provider:
        return get_provider(self.provider) if self.provider else infer_provider(self.base_url)

    def thinking_level(self) -> str:
        """What the person asked for, or the least this model accepts."""
        return self.reasoning or default_reasoning(self.model)

    def prices(self) -> tuple[float, float]:
        """The prices a run shows. On a key marked free that is nothing, by the person's
        word: the tool cannot see a key's tier."""
        if self.key_tier == "free":
            return self.price_in or 0.0, self.price_out or 0.0
        return self.list_prices()

    def list_prices(self) -> tuple[float, float]:
        """What the model costs on a paid key, which a spending cap always counts."""
        listed = known_price(self.model)
        if listed:
            base = listed
        elif self.is_gemini():
            base = FALLBACK_PRICE
        else:
            # An endpoint we have no price list for - a local model, or another
            # provider. Reporting Gemini's rates there would be a fiction; $0 is
            # right for local and honest about being unknown otherwise. Set real
            # numbers with --price-in / --price-out.
            base = (0.0, 0.0)
        return (self.price_in if self.price_in is not None else base[0],
                self.price_out if self.price_out is not None else base[1])


@dataclass
class Result:
    """What a run produced, for the CLI/wizard to report."""

    output: Path
    pages_total: int = 0
    pages_selected: int = 0
    pages_converted: int = 0
    pages_ocr: list[int] = field(default_factory=list)
    # The pages in pages_ocr the model did not refuse: its request failed, or its reply was
    # empty, for the reason given here.
    ocr_errors: dict[int, str] = field(default_factory=dict)
    failed: list[int] = field(default_factory=list)
    truncated: list[int] = field(default_factory=list)   # cut off at the output-token cap
    pages_small_images: list[int] = field(default_factory=list)  # images below figure size
    pages_notes: list[int] = field(default_factory=list)  # refused pages given study notes
    calls: int = 0
    tokens_in: int = 0
    tokens_out: int = 0
    cost: float = 0.0
    stopped_reason: str = ""
    unit: str = "page"          # what the counts above count: pages, or pictures (DOCX/PPTX)
    findings: list = field(default_factory=list)   # the document check's (screen.Finding)
