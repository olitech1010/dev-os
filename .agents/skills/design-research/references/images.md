# Photos for the product

Read this when a screen needs photos and the human gave none. `<skill>` is `.agents/skills/design-research`.

## 1. Which source

| `## Images` in `DESIGN.md` | Do |
|---|---|
| `Source: stock (default)` | Free licensed photos, as below |
| `Source: generated, approved by <name>` | Generate, with the `image` or `imagegen` skill |
| Missing | Ask once: "stock (default) or generated?" No answer or `/auto`: stock. Write it down |

The human's own photos outrank both.

## 2. Say who is in the picture

Before searching, write the audience: country, city, kind of place, age group, dress. Then list the pictures needed, one line each ("hero: a barber at work in a small Accra shop, wide").

- A product for Ghana, or anywhere in Africa, shows Black African people and African places. Do not fall back to white people because they are easier to find. The same rule holds for any region.
- Put the country in every search (`--place`). Still check by looking: a title that says "Ghana" may show a visitor, a map or a football team.
- If the country gives nothing, widen to the neighbouring region, then to the continent. Never drop the place and take whatever comes.

## 3. Search, look, pick

```bash
node <skill>/scripts/stock.js search --place Ghana "barber" "barbershop interior"
# read design-refs/stock/sheet.jpg, then open the likely ones full size
node <skill>/scripts/stock.js pick --dest public/images c2="A barber shaping a client's hairline in a roadside shop"
```

Two or three words per search work best. `pick` needs a description of what you saw, which becomes the alt text.

Reject a picture that shows: the wrong people or place, a watermark, a readable brand or logo, a recognisable child, suffering or poverty used as decoration, a crowd where one person is needed, or blur and low light that the design cannot carry.

## 4. Use it well

- Files live in the project. No hotlinks and no random-image or placeholder services.
- `CREDITS.md` and `credits.json` are written beside the files; keep them in the repository. CC BY and CC BY-SA also need the credit where visitors can find it (a credits page or footer link).
- Set `width`, `height` and the alt text; resize or compress anything over about 300 KB before shipping.
- A stock face is never a named customer, a testimonial, a staff member or an endorsement. No invented reviews.

## 5. When the search fails

The free sources are uneven and limit how often they answer. In this order:

1. Other words, then a wider place.
2. Free keys in the environment: `PIXABAY_API_KEY` (the best keyed source), or `OPENVERSE_CLIENT_ID` and `OPENVERSE_CLIENT_SECRET`; `PEXELS_API_KEY` if the human already has one (new keys were paused in 2026-12). Never write a key into a file. If Wikimedia answers "too many requests", the human can set `STOCK_UA` to their project's public address or a contact, which Wikimedia rewards with a higher limit.
3. Ask the human to download a few by hand. Their own photos are best. [nappy.co](https://nappy.co) offers CC0 photos of Black and Brown people, for a person to browse; the script does not fetch from it because its terms forbid automated access. Unsplash and Pexels in a browser work too. Note the author and source of each.
4. Ship the layout without photos (type, colour, real product screenshots) and say so.

Without a shell or a way to see pictures, do not pick blind: ask the human to choose and add the files.
