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
