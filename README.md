# SafeWalk
SafeWalk

Safer routes and a safety net for walking alone.

Walking home alone at night is something many women plan their whole evening around. SafeWalk helps in two ways: it recommends the safer-leaning route, and it watches your trip so someone can be alerted if something seems wrong.

Built in a 1-hour hackathon.

Live demo: [https://palak-hellowrld.github.io/safewalk/](https://palak-hellowrld.github.io/SafeWalk/)

Features
Safer route finder. Pick a start and destination. SafeWalk finds several walking routes and scores each from 0 to 100 using nearby street lights, lit paths, open businesses, and emergency phones. It shows the fastest and safest routes side by side.
Trip monitoring. Start a trip and SafeWalk alerts you if you stop moving for too long or wander more than 50 m off your route. The alarm is a repeating siren that stops when you tap "I'm OK."
Alert to a trusted contact. When an alert fires, it opens WhatsApp Web with your contact's number and a ready-to-send message including your last location. There are also text-message and copy-message options.
Friend view. A second tab shows the trip live, including any alert.
Find nearby. One tap to find emergency phones, police stations, bathrooms, bus stops, phone charging, hospitals and clinics, pharmacies, or convenience stores within 1.5 km, with walking times. "Walk here" plans the safest route to any result.
Community hazard pins. Report a broken light or an unsafe spot on the map. Routes passing near a hazard lose points, so the recommended route can change right away.
GPS-friendly design. Weak GPS readings are ignored, alerts pause if the signal drops (for example, when you go indoors), and the trip ends automatically within 30 m of the destination.
Simulation mode. Replays a walk so you can demo a stall or a detour without actually walking.
How to run
Download or clone this repo. Keep index.html, style.css, and app.js in the same folder.
Open index.html in a browser. An internet connection is required.
For Live GPS mode, serve it over localhost or https, since browsers block GPS on plain files:
python -m http.server

Then visit http://localhost:8000.

Quick demo
Click Demo route to see the fastest and safest routes.
Set Simulate to "User stops moving," enter a phone number, and click Start trip.
Watch the marker walk, freeze, and trigger the alarm and WhatsApp message.
Click Open friend view before starting to show the trusted contact's side.
How the safety score works

Each route is sampled every 25 m, and each sample earns up to 100 points:

Nearby	Points
Street lights or lit paths within 35 m	15 each, up to 3 (max 45)
An open-type business within 60 m	30
An emergency phone within 120 m	25

A route's score is the average of its samples. Each community-reported hazard within 40 m of the route then takes 15 points off, down to a minimum of 0.

Tech stack
Vanilla JavaScript, HTML, and CSS (no build step)
Leaflet for the map, with Esri street map tiles
OpenStreetMap data through the Overpass API (lights, businesses, emergency phones, nearby places)
OpenStreetMap Germany's foot-routing service for walking routes
Browser APIs: Geolocation, Web Audio, BroadcastChannel, localStorage
Limitations
The safety score is a proxy, not a guarantee. The weights are judgment calls and haven't been validated against real safety data. Street lights are often missing from OpenStreetMap, and business opening hours aren't checked yet.
Alerts aren't sent automatically. A web page can't send texts or WhatsApp messages by itself, so the user still has to tap send.
Friend view only works between tabs in the same browser for now.
Hazard reports are saved only in your own browser.
Browsers may pause GPS when the screen locks, which can interrupt Live GPS tracking.
Routing and map data come from free public services that can be slow or rate-limited.
Next steps
Backend for live tracking. A small Flask or FastAPI server with websockets so friends can follow a trip from any device through a shareable link.
Automatic alerts through Twilio or the WhatsApp Business API, so no tap is needed.
Shared hazard reports in a database, with upvotes so false reports fade out.
Time-aware scoring that checks business opening hours.
A phone app or installable web app that keeps tracking with the screen locked.
Validate the safety score against public lighting and incident data and tune the weights.
Smarter alerts that tell a crosswalk wait from a concerning stop, with an "Are you OK?" countdown.
Campus and city partnerships so reports reach the people who can fix lights and connect to existing blue-light phone systems.
Privacy by design: encrypted trip data, automatic deletion after arrival, and control over who sees your location.
Data credits

Map data © OpenStreetMap contributors. Map tiles © Esri.
