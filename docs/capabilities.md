# Capabilities

For the shared frontend and backend boundaries, read
[Product design and scope](product.md).

## Flight search

Search and compare flight information across flight sources, including schedules,
fares, connections, and options matching your travel dates and preferences.

Supported sources:

- Alaska Airlines
- Delta Air Lines
- United Airlines
- Expedia (cash searches and booking links)

The assistant does not book flights. See the
[flight skill](../skills/flight-search/SKILL.md) for source-specific limits.

## Hotel search

Find hotels for your destination and dates, compare their amenities, rooms and
cash or points rates, and check fees and cancellation terms.

- IHG
- Hilton
- Marriott
- Expedia (cash searches and booking links)

Current scope: one room, up to three adults. Chain sources also support room,
rate and points reads; Expedia supports hotel searches. The assistant does not
book rooms. See the
[hotel skill](../skills/hotel-search/SKILL.md).

## Route planning

Compare driving and public transit routes, estimate travel and arrival times,
and plan departures around your schedule and preferences.

- Google Maps

## Place information

Retrieve opening hours, aggregate ratings, attributed reviews, and website links
for precisely identified places, and find places near a position, without scraping
or persistent caching.

- Google Maps

## Weather

Get hourly weather, chance and amount of rain or snow, modeled air quality and
current official alerts for one local day, 1940 to 15 days ahead.

- Open-Meteo
- National Weather Service
- Visual Crossing

See the [weather skill](../skills/weather/SKILL.md).

## Spending and budgets

See what you spent by category, find transactions, compare income and expenses between
months, and check upcoming bills and your monthly budget.

- Monarch Money

The assistant only reads: it changes nothing in Monarch, moves no money and gives no
investment advice. The [Monarch guide](../packages/monarch/README.md) says who receives your
figures and what the limits are.

## Email

Search, read, and summarize email conversations, find messages by date or sender,
and identify important decisions and commitments.

- Gmail

## Calendars

View and manage calendar events, check availability, create or reschedule meetings,
review guest responses, and accept or decline invitations.

- Google Calendar

## Meeting scheduling

Coordinate meetings using email context and calendar availability, suggest suitable
times, send invitations, and arrange video calls when requested.

- Gmail
- Google Calendar
- Google Meet

## Tasks, reminders and saved notes

Save tasks and notes, find them by person, place, text or due date, and
complete, reopen or delete them. A task saved with an exact time is a one-time
reminder: an up-to-date iPhone app with notifications allowed alerts at that time. No
repeating reminders.

- Stored on this device

See the [todo skill](../skills/todo/SKILL.md).

## Pages and databases

Search, read, create, and edit pages and databases, organize information with
views, and discuss content through comments and replies.

- Notion

## Messaging and shared documents

Search and summarize conversations, send messages and replies, and read, create,
or edit shared documents within your connected workspace.

- Slack
