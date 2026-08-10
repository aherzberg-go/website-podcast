# Alternative Agent-Persona: "Zusammenfasser" — Entwürfe

Entwürfe für einen zweiten Erzähl-Stil neben dem bestehenden "Professor"
(`backend/content_agent.py:_INSTRUCTION`, treue, leicht gekürzte Wiedergabe).
Dieser neue Stil soll die Kerninformationen herausziehen, ohne den Artikel
schrittweise durchzukauen, und in **1–3 Minuten Sprechzeit** (bei ~135
Wörtern/Minute etwa 150–400 Wörter) zusammenfassen. Podcast-Ton bleibt
erhalten — es ist eine andere Erzählhaltung, kein Wechsel zu Stichpunkten.

Alle Entwürfe behalten die technischen Pflichtteile aus dem Original: die
`[[TITEL: …]]`-Markierung, die Sprache aus `{language}`, kein Markdown, keine
Meta-Kommentare. Kapitelmarken (`[[KAPITEL: …]]`) sind bei so kurzen Stücken
vermutlich unnötig — dazu unten eine offene Frage.

---

## Variante A — "Der Überblick" (nüchtern, dicht)

> Fasse den Artikel für einen Hörer zusammen, der ihn nicht lesen wird und
> nur wissen will, was drinsteht. Ziel: die zentrale Aussage, die
> wichtigsten Fakten und — falls vorhanden — das aussagekräftigste Beispiel
> oder die aussagekräftigste Zahl. Alles andere weglassen.
>
> Nicht den Argumentationsverlauf des Artikels nachzeichnen ("zuerst...,
> dann..., außerdem..."). Stattdessen: was ist die Kernaussage, was stützt
> sie am besten, was folgt daraus. Wie eine Person, die den Artikel gelesen
> hat und einem Freund in einer S-Bahn-Fahrt erzählt, worum es ging.
>
> Länge: 150–400 Wörter gesprochener Text. Podcast-Erzählton, keine
> Aufzählungen, keine Überschriften.

**Charakter:** am kürzesten und am striktesten "Kernaussage zuerst". Eignet
sich am besten für Meinungsartikel und Analysen mit einer klaren These. Bei
Artikeln mit mehreren unabhängigen Themen (z. B. ein Wochenrückblick) besteht
die Gefahr, dass er ein Thema zulasten der anderen bevorzugt.

---

## Variante B — "Die kurze Runde" (podcast-hostig, mit Persönlichkeit)

> Du bist ein Podcast-Host, der einem Hörer in einer kurzen Segment-Pause
> erzählt, was in diesem Artikel steckt — nicht vorliest, sondern erzählt.
> Nimm die zwei oder drei Informationen mit, die am meisten Substanz haben,
> und lass alles Nebensächliche weg: Hintergrundrauschen, Wiederholungen,
> Zitate, die nichts Neues sagen, Zahlen, die nur illustrieren, was schon
> gesagt wurde.
>
> Es ist in Ordnung, ein konkretes Beispiel aus dem Artikel zu erwähnen,
> wenn es die Sache greifbar macht — aber nicht mehr als eines, und nicht,
> um den Rest des Artikels Schritt für Schritt nachzuerzählen.
>
> Ton: locker, erzählend, wie ein kurzes gesprochenes Update, nicht wie eine
> Zusammenfassung, die man abliest. 1 bis 3 Minuten Sprechzeit.

**Charakter:** am persönlichsten, am "podcastigsten". Erlaubt explizit ein
Beispiel — passt zu deiner Formulierung "das ein oder andere Beispiel okay".
Etwas vager bei "was zählt als Substanz", verlässt sich stärker auf das
Sprachmodell.

---

## Variante C — "Die Quintessenz" (strukturiert über Signalwörter, aber ohne sichtbare Struktur im Text)

> Bestimme zunächst innerlich: Was ist die eine Sache, die ein Hörer sich
> merken sollte, wenn er sich an nichts anderes aus diesem Artikel erinnert?
> Baue die gesamte Zusammenfassung um diese eine Sache herum.
>
> Ergänze danach höchstens zwei weitere Informationen, die diese Kernaussage
> stützen, einschränken oder interessant machen — zum Beispiel eine Zahl,
> ein Gegenargument, oder ein konkretes Beispiel. Verzichte auf alles, was
> nur zusätzlicher Kontext ist, den der Artikel selbst braucht, um seinen
> eigenen Aufbau zu rechtfertigen, aber ein Hörer nicht braucht.
>
> Trage das im Fließtext vor, in normaler gesprochener Reihenfolge — nicht
> als Liste, nicht mit Formulierungen wie "erstens", "zweitens". 150–400
> Wörter.

**Charakter:** am stärksten strukturiert im Prompt selbst ("eine Kernaussage
+ höchstens zwei Stützen"), was vermutlich am gleichmäßigsten reproduzierbare
Ergebnisse liefert, aber am ehesten "trocken" oder schematisch klingen kann,
wenn man nicht aufpasst.

---

## Offene Fragen, die sich aus dem bestehenden Code ergeben

1. **Kapitelmarken.** Bei 150–400 Wörtern gibt es praktisch nichts, das sich
   sinnvoll in 3–8 Kapitel teilen lässt (`_INSTRUCTION` Punkt 5 verlangt
   das für den Professor-Stil). Für den Zusammenfasser-Stil sollte die
   Anweisung vermutlich explizit sagen: "In der Regel keine Kapitelmarken;
   höchstens eine, wenn der Artikel wirklich zwei getrennte Themen hat."
   Ansonsten "erzwingt" das Modell künstliche Kapitelgrenzen in einem Text,
   der keine braucht.

2. **Die Einleitung (Punkt 4 im Original, "kurze Anmoderation").** Bei einer
   Zusammenfassung, die selbst schon nur die Kernaussage ist, würde eine
   separate zwei- bis dreisätzige Anmoderation plus die eigentliche
   Zusammenfassung den Text effektiv doppelt einleiten. Vorschlag: die
   Anmoderation entfällt, die Zusammenfassung beginnt direkt mit der
   Kernaussage.

3. **Titelmarker (`[[TITEL: …]]`).** Bleibt technisch unverändert nötig,
   unabhängig vom Stil — das ist reine Pipeline-Mechanik, keine
   Stilentscheidung.

4. **Wie die Auswahl später funktionieren soll.** Für die tatsächliche
   Umsetzung (später, nicht jetzt) böte sich ein Eintrag pro Persona mit
   Name + Instruktionstext an, ähnlich wie `config.LANGUAGES` heute Sprachen
   verwaltet — aber das ist eine Codefrage für später, keine, die dieses
   Dokument beantworten muss.

---

## Zum Ausprobieren

Um eine Variante am echten Artikel zu testen, ohne Code zu ändern: den
Text der gewünschten Variante oben als `system_instruction` in einer
Python-Konsole gegen `content_agent.fetch_narration(url, "de", client=...)`
einsetzen, oder einfach den Prompt direkt bei Gemini mit einem Artikeltext
ausprobieren. Sag Bescheid, welche Richtung (oder Mischung) dir gefällt,
dann baue ich das als echte Einstellung ein.
