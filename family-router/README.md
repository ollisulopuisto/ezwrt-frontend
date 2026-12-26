# Family router

An idea for a product built on EZ-WRT, not a decision. Nothing in this folder is
part of the app or its build.

**Goal:** give good used routers a second life with OpenWrt, and sell them to
families with kids. The buyer never sees OpenWrt.

> **The router your internet company should have given you.**
> Fewer ads. A real bedtime. Kept secure. Fast.

## The prototype

Open `prototype.html` in a browser. It is one file with a pretend living room
and a pretend phone, and it changes nothing real. It runs in Finnish, Swedish
and English. All its text is in the table `T`; to add a language, translate one
block and add it to `LOC` and `LN`.

It tests the wording and the order of the steps, not what a router can do.
Hand it to a parent, say nothing, and note where they hesitate. The section at
the bottom shows the time each step took. The translations have not been checked
by a native speaker.

## Decisions so far

| Question | Choice | Why |
|---|---|---|
| What fits in the app? | Only what a tired parent would use at 9 pm | No charts, VPN, port forwarding, IP or MAC addresses |
| How are kids' devices found? | They are not: everything on the home's old Wi-Fi name follows bedtime, and grown-ups join a second Wi-Fi | Phones change their address, so a rule per device is easy to dodge |
| How do devices move over? | The new router takes over the old Wi-Fi name and password | Nothing at home has to be set up again |
| What stays on at night? | TVs and gadgets, chosen in setup | Otherwise bedtime breaks the house |
| The router's button | Pauses the kids' Wi-Fi for 30 minutes | Works without a phone, and shows what the product does |
| Where is the grown-ups' code? | On a printed card | A child could scan a sticker on the router |
| What can parents see? | Never what a child looks at | A selling point, and less sensitive data to protect |
| Confirming a change | Pauses and bedtimes should not need it | EZ-WRT undoes a change that is not confirmed in 90 seconds, which would undo a pause |

## Pairing the first device

A design, not built. The aim: only someone holding the card and standing at the
router can become its first owner, and no parent ever handles a router password.

**What the parent does**

1. Plug in the router and wait for the light.
2. Press the button. The setup Wi-Fi comes on for 10 minutes.
3. Scan the card. The app joins that Wi-Fi and pairs.

**What the QR code holds**

`https://<domain>/pair#wifi=Setup-7F3K&pass=...&key=...&code=...`

| Part | Purpose |
|---|---|
| `wifi`, `pass` | Join the setup Wi-Fi: a random name without brand, model or serial number, and a long random password |
| `key` | Fingerprint of the router's own key, so that a fake router is refused |
| `code` | Registers the first phone or computer, then stops working until a reset |

It is a link so that the normal camera can open the app, or a page that leads to
the app store. What follows the `#` is not sent to the website, and that page
must not load anything from others or pass it on.

**Rules**

| Rule | Why |
|---|---|
| The setup Wi-Fi is off until the button is pressed, and off until a reset once a device is paired | Nothing to find or attack from a distance |
| The code is accepted only over the setup Wi-Fi or a cable straight to one computer, during the same 10 minutes: not from the internet or the home Wi-Fi | A leaked code is useless elsewhere |
| The network name is visible | Hiding it adds no real security, and makes joining less reliable |
| The app uses HTTPS, and goes on only if the router's key matches the card | A browser cannot make that check, see below |
| Each phone makes a key in its secure chip, unlocked by face or fingerprint. The router stores the public half | Works without internet, and there is no password to steal |
| A paired device may use the family features, not root | A stolen one cannot take over the system |
| SSH is off. If support needs it: keys only, from inside the home only | No password to guess |
| Post-quantum key exchange only as part of standard TLS (`X25519MLKEM768`) | Never our own cryptography. The Wi-Fi itself is not covered, so do not advertise it |

**Without a phone: a computer and its browser**

Everything the phone app does must also work in the browser, both setup and
everyday use.

1. Press the button. Join the setup Wi-Fi with the password from the card, or
   plug the computer into the router with a cable.
2. The setup page opens, or the parent types the address on the card. They enter
   the setup code: five tries per button press, one device at a time.
3. The router goes online and gets a real certificate for its own address, such
   as `7f3k.<domain>`.
4. The browser moves to that address over HTTPS. Only there does the parent
   create a passkey, or a password where passkeys do not work.

Steps 1 and 2 use plain `http`. *By Wi-Fi*, the setup network encrypts them, and a fake network
that does not know the password cannot complete the connection. Someone who has
the card may still be able to listen in. A certificate the router makes itself
would show a security warning, and teach parents to click past those.

The certificate cannot be put in at the factory: it lasts 90 days or less, and
may have expired on the shelf.

- The router makes its own key, and the key never leaves it.
- The certificate needs a small online service that handles the DNS records. If
  that stays down, browsers show warnings once the certificate runs out. The
  phone app is not affected.
- Certificates are listed publicly, so the address is random.
- A passkey belongs to one router's address, never to the shared domain.
- With the internet down, the router answers for its own address, so the page
  still opens. A browser that uses its own DNS service may not find it.
- Let's Encrypt limits new certificates per domain and week. Check the limit
  before selling many.

*By cable*, the page is plain `http` too, but the parent can see which box the
cable goes to. The danger is a cable that leads to the old box or a switch, where
everyone on that network could reach the setup page. So:

- It works only on the home (LAN) ports, never on the internet port.
- The router accepts one computer. If it sees several devices or another router,
  it refuses and says "Plug the cable straight into your computer."

**The card and the email.** The card is printed. The receipt email carries the
same code as a link to tap, because a phone cannot scan its own screen. The
seller deletes their copy once it is sent.

**Later on**

- *Another phone or computer:* a paired one shows a code that works for a few
  minutes.
- *A lost one:* removed from another paired device.
- *All lost, or a new owner:* a reset removes every device, and the card
  works again. A child can do this too, but the parents' devices stop working, so
  they will notice.

**Weak spot:** anyone with the card or the email who can also reach the router can
reset it and take it over. Earlier owners keep that ability too.

**Needed:** a flashing script that makes the keys and prints the card, and stores
them where a reset does not erase them; a small pairing service on the router,
reviewed by someone else before anything is sold; a domain; and the certificate
service.

**Open questions**

- The prototype does not match this yet: it has no button press before the scan,
  and other grown-ups join the Wi-Fi that never sleeps with the same card. Here
  the card stops working after pairing, so they would join from a paired device.
- The button also pauses the kids' Wi-Fi. It should mean "pair" only while no
  device is paired.
- Typing by hand when the camera fails: a short code needs a method that also
  proves the router is genuine, such as a password-authenticated key exchange.
- Do OpenWrt's TLS library and both phone systems support the post-quantum
  exchange?
- What does a parent with only a browser do if the certificate has run out? A
  reset works, but loses the settings.

## Limits to be honest about

- Mobile data is out of reach.
- Ad blocking will not stop most YouTube ads or ads inside many apps.
- If the old box keeps its Wi-Fi on, kids can use that instead.

## To test on a real router first

1. Can it join the old Wi-Fi to check the password?
2. Do devices move over by themselves when it takes the old name?
3. Does the button stop a video that is already playing?
4. Does flow offloading (Fast Forwarding) let a running video continue past
   bedtime?
5. Can it update itself, and go back if the internet does not return?
6. Can the button switch on a Wi-Fi for 10 minutes, and do the card's details
   survive a reset?
7. Can it tell one computer on a cable from a whole network, on every LAN port?

## To settle before selling

- **EU Cyber Resilience Act:** someone who substantially modifies a product can
  count as its manufacturer. The main duties start on 11 December 2027. Whether
  this covers used routers with new firmware needs proper advice.
- **OpenWrt's name:** the [trademark policy](https://openwrt.org/trademark)
  allows business use and requires a disclaimer.
- **GPL:** source code for the GPL parts has to be offered to buyers.
- **Updates:** "until December 2029" in the prototype is a placeholder.

## Not in the first version

Control from outside the home, app store apps, screen time statistics and
blocking of single apps.
