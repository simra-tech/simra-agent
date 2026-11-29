// satacc: saturating accumulator. Reference model (behavioural). Specification: ../spec.md.
module satacc (
    input  wire               clk,
    input  wire               rst,
    input  wire               clr,
    input  wire               en,
    input  wire signed [7:0]  x,
    output reg  signed [11:0] acc,
    output reg                ovf
);
    // The sum with one guard bit: a 12-bit value plus an 8-bit value fits in 13 bits.
    wire signed [12:0] sum = acc + x;
    // The sum is out of range when the guard bit differs from the sign bit of the result.
    wire limit = sum[12] ^ sum[11];

    always @(posedge clk) begin
        if (rst || clr) begin
            acc <= 12'sd0;
            ovf <= 1'b0;
        end else if (en) begin
            if (limit) begin
                // Saturate: the sign of the sum, then the inverted sign in every other bit.
                acc <= {sum[12], {11{~sum[12]}}};
                ovf <= 1'b1;
            end else begin
                acc <= sum[11:0];
            end
        end
    end
endmodule
