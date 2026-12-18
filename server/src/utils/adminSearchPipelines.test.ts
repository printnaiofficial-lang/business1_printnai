import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import mongoose, { type PipelineStage } from "mongoose";
import { test } from "node:test";
import {
    buildAdminOrderSearchPipeline,
    buildAdminShopSearchPipeline,
    createAdminOrderSearchResponse,
    createAdminShopSearchResponse,
    createLiteralSubstringRegex,
} from "./adminSearchPipelines.js";

function findMatchStages(pipeline: PipelineStage[]): Record<string, unknown>[] {
    return pipeline
        .filter(
            (stage): stage is PipelineStage.Match =>
                "$match" in stage
        )
        .map((stage) => stage.$match as Record<string, unknown>);
}

function findFacet(pipeline: PipelineStage[]) {
    const stage = pipeline.find(
        (candidate): candidate is PipelineStage.Facet =>
            "$facet" in candidate
    );
    assert.ok(stage);
    return stage.$facet;
}

function findLookupStages(pipeline: PipelineStage[]) {
    return pipeline
        .filter(
            (stage): stage is PipelineStage.Lookup =>
                "$lookup" in stage
        )
        .map((stage) => stage.$lookup);
}

test("literal search regex preserves case-insensitive substring semantics", () => {
    const regex = createLiteralSubstringRegex("A.*(b)");

    assert.ok(regex);
    assert.equal(regex.flags, "i");
    assert.equal(regex.test("prefix a.*(B) suffix"), true);
    assert.equal(regex.test("prefix aXXXb suffix"), false);
});

test("shop pipeline searches direct shop fields and the related owner's name", () => {
    const pipeline = buildAdminShopSearchPipeline({
        search: "needle",
        userCollection: "users",
        skip: 20,
        limit: 20,
    });
    const lookup = findLookupStages(pipeline)[0];
    const matches = findMatchStages(pipeline);

    assert.equal(lookup.from, "users");
    assert.equal(lookup.as, "__adminSearchOwner");
    assert.deepEqual(
        Object.keys((matches[0].$or as Record<string, unknown>[])[0]),
        ["name"]
    );
    assert.deepEqual(
        (matches[0].$or as Record<string, unknown>[]).map((clause) =>
            Object.keys(clause)[0]
        ),
        ["name", "owner_name", "phone", "__adminSearchOwner.0"]
    );
    assert.equal(pipeline.some((stage) => "$in" in stage), false);
});

test("order pipeline searches all existing fields and filters related customers by role", () => {
    const pipeline = buildAdminOrderSearchPipeline({
        search: "needle",
        userCollection: "users",
        shopCollection: "shops",
        skip: 0,
        limit: 20,
    });
    const lookups = findLookupStages(pipeline);

    assert.deepEqual(
        lookups.slice(0, 2).map((lookup) => lookup.from),
        ["users", "shops"]
    );
    const customerPipeline = lookups[0].pipeline;
    assert.ok(customerPipeline);
    const customerRoleMatch = customerPipeline.find(
        (stage): stage is PipelineStage.Match => "$match" in stage
    );
    assert.ok(customerRoleMatch);
    assert.equal(customerRoleMatch.$match.role, "customer");

    const customerSearchMatch = customerPipeline.find(
        (stage): stage is PipelineStage.Match =>
            "$match" in stage && "$or" in stage.$match
    );
    assert.ok(customerSearchMatch);
    assert.deepEqual(
        (customerSearchMatch.$match.$or as Record<string, unknown>[]).map(
            (clause) => Object.keys(clause)[0]
        ),
        ["name", "email", "phone"]
    );

    const shopPipeline = lookups[1].pipeline;
    assert.ok(shopPipeline);
    const shopSearchMatch = shopPipeline.find(
        (stage): stage is PipelineStage.Match =>
            "$match" in stage && "$or" in stage.$match
    );
    assert.ok(shopSearchMatch);
    assert.deepEqual(
        (shopSearchMatch.$match.$or as Record<string, unknown>[]).map(
            (clause) => Object.keys(clause)[0]
        ),
        ["name", "city", "phone"]
    );

    const orderSearchMatch = findMatchStages(pipeline).at(-1);
    assert.ok(orderSearchMatch);
    assert.deepEqual(
        (orderSearchMatch.$or as Record<string, unknown>[]).map(
            (clause) => Object.keys(clause)[0]
        ),
        [
            "order_number",
            "__adminSearchCustomer.0",
            "__adminSearchShop.0",
        ]
    );
});

test("order pipeline includes exact ObjectId search only for valid ObjectIds", () => {
    const objectId = new mongoose.Types.ObjectId();
    const validPipeline = buildAdminOrderSearchPipeline({
        search: objectId.toHexString(),
        userCollection: "users",
        shopCollection: "shops",
        skip: 0,
        limit: 20,
    });
    const validSearchMatch = findMatchStages(validPipeline).at(-1);
    assert.ok(validSearchMatch);
    const validClauses = validSearchMatch.$or as Record<string, unknown>[];
    assert.deepEqual(validClauses[1], { _id: objectId });

    const invalidPipeline = buildAdminOrderSearchPipeline({
        search: "not-an-object-id",
        userCollection: "users",
        shopCollection: "shops",
        skip: 0,
        limit: 20,
    });
    const invalidSearchMatch = findMatchStages(invalidPipeline).at(-1);
    assert.ok(invalidSearchMatch);
    assert.deepEqual(
        (invalidSearchMatch.$or as Record<string, unknown>[]).map(
            (clause) => Object.keys(clause)[0]
        ),
        [
            "order_number",
            "__adminSearchCustomer.0",
            "__adminSearchShop.0",
        ]
    );
});

test("pipelines apply status, stable ordering, exact counts, and pagination in MongoDB", () => {
    const shops = buildAdminShopSearchPipeline({
        search: "",
        status: "approved",
        userCollection: "users",
        skip: 40,
        limit: 20,
    });
    assert.deepEqual(findMatchStages(shops)[0], {
        approvalStatus: "approved",
    });
    assert.equal(shops.some((stage) => "$sort" in stage), false);
    const shopFacet = findFacet(shops);
    assert.deepEqual(
        (shopFacet.results[0] as PipelineStage.Sort).$sort,
        { createdAt: -1, _id: -1 }
    );
    assert.deepEqual(shopFacet.totalRecords, [{ $count: "count" }]);
    assert.equal((shopFacet.results[1] as PipelineStage.Skip).$skip, 40);
    assert.equal((shopFacet.results[2] as PipelineStage.Limit).$limit, 20);

    const orders = buildAdminOrderSearchPipeline({
        search: "",
        status: "placed",
        userCollection: "users",
        shopCollection: "shops",
        skip: 20,
        limit: 10,
    });
    assert.deepEqual(findMatchStages(orders)[0], { status: "placed" });
    assert.equal(orders.some((stage) => "$sort" in stage), false);
    const orderFacet = findFacet(orders);
    assert.deepEqual(
        (orderFacet.results[0] as PipelineStage.Sort).$sort,
        { _id: -1 }
    );
    assert.deepEqual(orderFacet.totalRecords, [{ $count: "count" }]);
    assert.equal((orderFacet.results[1] as PipelineStage.Skip).$skip, 20);
    assert.equal((orderFacet.results[2] as PipelineStage.Limit).$limit, 10);
});

test("population lookups preserve missing references and project selected fields", () => {
    const shops = buildAdminShopSearchPipeline({
        search: "",
        userCollection: "users",
        skip: 0,
        limit: 20,
    });
    const shopFacet = findFacet(shops);
    assert.equal(
        shopFacet.results.some((stage) => "$unwind" in stage),
        false
    );
    const ownerProjection = shopFacet.results.find(
        (stage): stage is PipelineStage.Lookup =>
            "$lookup" in stage && stage.$lookup.as === "__adminOwner"
    );
    assert.ok(ownerProjection);
    assert.deepEqual(ownerProjection.$lookup.pipeline?.at(-1), {
        $project: { _id: 1, name: 1 },
    });
    const shopResultProjection = shopFacet.results.find(
        (stage): stage is PipelineStage.Project =>
            "$project" in stage &&
            "_id" in stage.$project &&
            "approvalStatus" in stage.$project
    );
    assert.ok(shopResultProjection);
    assert.deepEqual(shopResultProjection.$project, {
        _id: 1,
        name: 1,
        address: 1,
        owner_name: 1,
        phone: 1,
        city: 1,
        approvalStatus: 1,
        is_open: 1,
        createdAt: 1,
        owner_id: 1,
    });
    assert.ok(
        shopFacet.results.some(
            (stage) =>
                "$set" in stage &&
                "owner_id" in stage.$set &&
                JSON.stringify(stage.$set.owner_id).includes("$ifNull")
        )
    );

    const orders = buildAdminOrderSearchPipeline({
        search: "",
        userCollection: "users",
        shopCollection: "shops",
        skip: 0,
        limit: 20,
    });
    const orderFacet = findFacet(orders);
    const customerPopulation = orderFacet.results.find(
        (stage): stage is PipelineStage.Lookup =>
            "$lookup" in stage && stage.$lookup.as === "__adminCustomer"
    );
    const shopPopulation = orderFacet.results.find(
        (stage): stage is PipelineStage.Lookup =>
            "$lookup" in stage && stage.$lookup.as === "__adminShop"
    );
    assert.ok(customerPopulation);
    assert.ok(shopPopulation);
    assert.deepEqual(customerPopulation.$lookup.pipeline?.at(-1), {
        $project: { _id: 1, name: 1, email: 1 },
    });
    assert.deepEqual(shopPopulation.$lookup.pipeline?.at(-1), {
        $project: { _id: 1, name: 1, city: 1 },
    });
    const orderResultProjection = orderFacet.results.find(
        (stage): stage is PipelineStage.Project =>
            "$project" in stage &&
            "_id" in stage.$project &&
            "order_number" in stage.$project
    );
    assert.ok(orderResultProjection);
    assert.deepEqual(orderResultProjection.$project, {
        _id: 1,
        order_number: 1,
        customer_id: 1,
        shop_id: 1,
        status: 1,
        price_estimate: 1,
        final_price: 1,
        estimate_status: 1,
        estimate_note: 1,
        estimated_time_minutes: 1,
        file_name: 1,
        file_type: 1,
        file_size: 1,
        total_pages: 1,
        copies: 1,
        paper_size: 1,
        sides: 1,
        color_mode: 1,
        pageSelection: 1,
        customPages: 1,
        colorPages: 1,
        bwPages: 1,
        pagesPerSide: 1,
        special_instructions: 1,
    });
    assert.ok(
        orderFacet.results.some(
            (stage) =>
                "$set" in stage &&
                "customer_id" in stage.$set &&
                JSON.stringify(stage.$set.customer_id).includes("$ifNull")
        )
    );
    assert.ok(
        orderFacet.results.some(
            (stage) =>
                "$set" in stage &&
                "shop_id" in stage.$set &&
                JSON.stringify(stage.$set.shop_id).includes("$ifNull")
        )
    );
});

test("response helpers preserve pagination fields, counts, projections, and order timestamps", () => {
    const shop = { _id: "shop-1", name: "Shop" };
    assert.deepEqual(
        createAdminShopSearchResponse(
            { totalRecords: [{ count: 21 }], results: [shop] },
            2,
            20
        ),
        {
            success: true,
            count: 21,
            shops: [shop],
            pagination: {
                totalRecords: 21,
                currentPage: 2,
                pageSize: 20,
                totalPages: 2,
            },
        }
    );

    const orderId = new mongoose.Types.ObjectId("65a000000000000000000001");
    const order = { _id: orderId, order_number: "PN-1" };
    assert.deepEqual(
        createAdminOrderSearchResponse(
            { totalRecords: [{ count: 1 }], results: [order] },
            1,
            20
        ),
        {
            success: true,
            orders: [
                {
                    ...order,
                    createdAt: orderId.getTimestamp().toISOString(),
                },
            ],
            pagination: {
                totalRecords: 1,
                currentPage: 1,
                pageSize: 20,
                totalPages: 1,
            },
        }
    );
});

test("admin search handlers use aggregation instead of preliminary ID queries", () => {
    const source = readFileSync(
        new URL("../routes/admin.ts", import.meta.url),
        "utf8"
    );
    const section = (startMarker: string, endMarker: string) => {
        const start = source.indexOf(startMarker);
        const end = source.indexOf(endMarker, start + startMarker.length);
        assert.notEqual(start, -1);
        assert.notEqual(end, -1);
        return source.slice(start, end);
    };

    const shops = section(
        "/* GET: Admin shop directory */",
        "/* GET: Admin customer directory */"
    );
    const orders = section(
        "/* GET: Admin order directory */",
        "/* GET: Admin analytics */"
    );

    assert.match(shops, /Shop\.aggregate/);
    assert.doesNotMatch(shops, /(?:User|Shop)\.find\(/);
    assert.match(orders, /Order\.aggregate/);
    assert.doesNotMatch(orders, /(?:User|Shop|Order)\.find\(/);
});
