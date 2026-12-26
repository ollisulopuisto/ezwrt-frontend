# Family router

An idea for a product built on EZ-WRT, not a decision. Nothing in this folder is
part of the EZ-WRT app or its build.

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

## The software

A first version for the router, in `files/`. It works in tests, and has **never
run on a real router**.

```bash
node family-router/make-card.mjs           # secrets and a card for one router
npm run test:family-router                 # needs Docker
```

`make-card.mjs` writes `cards/Setup-XXXX/`. Print its `card.html`. Copy its
`files/` over a copy of `family-router/files/`, and give the result to OpenWrt's
Image Builder as `FILES=`. Each router gets an image of its own, because only
what is in the image survives a reset. The image needs `uhttpd uhttpd-mod-ubus
rpcd ip-bridge` and no LuCI. Never commit `cards/`.

### Three networks

| Wi-Fi | For | Bedtime and breaks | Opens the page | Reaches |
|---|---|---|---|---|
| Home (the old name), and all cables | Kids, TVs, gadgets | Yes, except chosen devices | No | Internet |
| Grown-ups | Parents | No | Yes | Internet, and Home for printing |
| Guest, off at first | Visitors | No | No | Internet |

Two radios are enough: each sends out several names.

### First setup, on a phone or a computer

1. Press the WPS button. The setup Wi-Fi comes on for 10 minutes.
2. Scan the card's code, which is an ordinary Wi-Fi code, or type the password.
   Or plug a computer straight into the router *before* pressing the button.
3. Type the code from the card. Choose both Wi-Fi names and passwords, and a
   password for the page.
4. Join the grown-ups' Wi-Fi. The page is at `http://192.168.72.1`.

None of this needs internet, an app, a domain or a certificate.

| Rule | Why |
|---|---|
| The setup Wi-Fi is off except for 10 minutes after the button | Nothing to find or attack from a distance |
| The code works in that time only, for five tries, until one device has used it. A reset makes it work again | A leaked code is useless without pressing the button |
| A cable counts only if there is one computer on it and no other router | A cable to the old box would show the page to everyone there |
| The page opens only from the grown-ups' Wi-Fi | It is plain `http`: the Wi-Fi encrypts it, and the kids are not on that Wi-Fi |
| The page's login can use the family features and nothing else. Root has no login and SSH is off | A stolen password does not take over the system |
| Setup refuses one password for two things | The kids' password must not open the grown-ups' Wi-Fi |

After setup, the same button pauses Home for 30 minutes, or ends the break.

**Weak spots.** Anyone with the card who can reach the router can reset it and
take it over; earlier owners keep that ability. A hacked device on the grown-ups'
Wi-Fi, or a child who learns its password, can listen for the page's password.
There is no limit on wrong passwords there.

**If the page's password is lost,** the only way back is a reset and the card.

**The card by email** can be the same page. The seller deletes the `cards/` folder
once the router is flashed and the email is sent.

### Checked, and not

| Checked | How |
|---|---|
| Setup, code, tries, login, permissions, pause, bedtime, guest | 21 tests on the real `rpcd`, `uhttpd` and `uci`, in CI |
| Who reaches what, and that a running video stops while the TV and the parents go on | By hand, with the rules that the real `fw4` makes from these settings |
| The page in four languages | By hand in Chromium at phone size |

Not checked: anything on a real router, IPv6, real phones, and whether phones open
the setup page by themselves. Nobody else has reviewed the security.

### Not built yet

- Ad blocking and automatic updates, both promised at the top of this page.
- An image build. An ordinary update image would lack the card, and a reset after
  it would leave the router without a way in.
- Checking the old Wi-Fi's password, as the prototype does.
- Breaks for one child, and different bedtimes on different days.

### Later on

- A phone app that signs in with a key from the phone's secure chip.
- Real certificates and passkeys. They need a domain and a small online service.

## Limits to be honest about

- Mobile data is out of reach.
- During bedtime, the grown-ups' Wi-Fi cannot use a printer that does not stay on.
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
7. Do phones open the setup page by themselves?
8. Does nothing get past bedtime over IPv6?
9. Can it tell one computer on a cable from a whole network, on every LAN port?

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
