-- FN8DC BAR Karteneditor
-- SPDX-License-Identifier: GPL-2.0-or-later
local percent = 100

function gadget:GetInfo()
    return {
        name = "FN8DC map unit speed",
        desc = "Applies the map's movement speed multiplier to all mobile units",
        license = "GNU GPL, v2 or later",
        layer = 100,
        enabled = true,
    }
end

if not gadgetHandler:IsSyncedCode() then
    return
end

local source = "fn8dc_map_unit_speed"
local factor = percent / 100
local accelerationFactor = (factor + 1) / 2

local function setModifiers(speed, acceleration)
    local attributes = GG.UnitAttributes
    if not attributes or not attributes.SetUnitDefModifier then
        Spring.Echo("[FN8DC] The map's speed multiplier requires BAR's Unit Attributes API.")
        return
    end
    for defID, def in pairs(UnitDefs) do
        if not def.isImmobile and def.speed > 0 then
            attributes.SetUnitDefModifier(defID, "speed", speed, source)
            attributes.SetUnitDefModifier(defID, "maxAcc", acceleration, source)
            attributes.SetUnitDefModifier(defID, "maxDec", acceleration, source)
        end
    end
end

function gadget:Initialize()
    setModifiers(factor, accelerationFactor)
end

function gadget:Shutdown()
    setModifiers(nil, nil)
end
